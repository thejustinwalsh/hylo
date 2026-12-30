# Hylo Optimizer

Hylo transforms TypeScript and JavaScript during builds. Eight JavaScript passes can remove temporary records, reuse scratch objects, simplify expressions, stabilize shapes, cache bounds, unroll loops, inline helpers, and split command buffers. The Vite and Bun adapters enable these passes by default. A caller can supply an explicit pass list.

**Experimental research software.** Test optimized builds against the same inputs as your original build. Some real programs and runtime environments may expose unsupported patterns or incorrect transformations. The examples and benchmarks carry their tested scope.

## Install

```sh
npm install -D https://github.com/thejustinwalsh/hylo/releases/download/optimizer-v0.1.0-experimental.0/hylo-optimizer-0.1.0-experimental.0.tgz
```

The package is an ES module with compiled JavaScript and TypeScript declarations. It uses TypeScript 5.9.3 as its checker. The release is built from the public [Hylo repository](https://github.com/thejustinwalsh/hylo).

## Vite

```ts
import { defineConfig } from "vite";
import { hylo } from "hylo-optimizer/vite";

export default defineConfig({
  plugins: [hylo()],
});
```

Hylo runs before Vite bundles supported application JavaScript and TypeScript modules. It returns transformed code and a source map. Vite handles JSX and asset requests. Dependencies are excluded by default.

To run a specific pass and print the compiler's decisions,

```ts
import { defineConfig } from "vite";
import { simplifyPass } from "hylo-optimizer";
import { hylo } from "hylo-optimizer/vite";

export default defineConfig({
  plugins: [
    hylo({
      passes: [simplifyPass],
      onDecisions(file, decisions) {
        for (const decision of decisions) {
          if (decision.status === "applied") console.log(file, decision.optimization);
        }
      },
    }),
  ],
});
```

Use `passes: []` to emit JavaScript with no optimization passes. Add `// @hylo-ignore` to a source file to bypass the transformation.

The native app bundler chooses its own defaults for Bun AOT, Static Hermes and Hermes bytecode. Static Hermes runs `numeric-loop-versioning` over application modules. Bun AOT and Hermes bytecode currently default to no JavaScript passes. To enable the standard pipeline for a native build, pass `--optimize game` or `--optimize all`. The latter includes eligible three.js modules. The published `three.webgpu*.js` bundles are excluded because they contain the TSL node graph.

For a loop such as `let total = seed; for (let i = 0; i < count; i++) total += i * scale;` the pass checks the local inputs once. When all are numbers, numeric locals let Static Hermes emit double arithmetic. The original loop handles all other inputs, including objects with coercion hooks. This limited form of loop versioning allows up to three versions per function, one per eligible loop. Calls, property accesses and array reads in the update are ineligible. Run [the comparison](../packages/bundler/native/hermes/experiments/optimizer/numeric-loop.sh) with a macOS Static Hermes build to check the generated C, timings and checksums. Use `--optimize none` to skip the source pass.

The separate Static Hermes backend can accelerate property access, array elements and calls even with `--optimize none`. This happens as the main unit compiles to machine code. The build records `fastPaths: true` in `hylo-build.json` when the release kit supports it. See the [runtime checks and measurements](../packages/bundler/native/hermes/PLAN.md).

## Typed functions on Static Hermes

Mark a single top-level function with `/** @hyloTyped */` in a JavaScript or TypeScript module, or use a file ending in `.hermes.ts` to opt in all eligible functions. The native bundler collects eligible functions before Vite or Bun removes their annotations. This applies to iOS release and Android release with `--aot`. Use `--optimize none` to disable it.

```ts
// score.js
/** @hyloTyped */
function score(count, scale, total) {
  for (let i = 0; i < count; ++i) total += i * scale;
  return total;
}
```

Call the function as usual. Named declarations can stay private. A scalar kernel uses required numeric parameters and a final numeric return. Parameter and return annotations can be omitted or written as `number`. Supported code includes arithmetic, initialized numeric `const` and `let` locals, updates to mutable locals and simple `for` loops.

TypeScript modules and strict scripts can also annotate array parameters as `Float32Array` or `Float64Array`. In this form the optimizer can type loop counters, bounds, and other values it proves numeric while retaining JavaScript element reads, writes, and arithmetic on values read from the array. Annotations on the arrays select the optimization. Callers can still pass ordinary arrays or proxies with the same property semantics. Functions that call other functions or capture outside values stay in JavaScript.

The compiler collects selected functions in one typed startup unit. The page checks the scalar inputs and the installed function before dispatch, or runs the original body. Debug builds, browser builds and worker VMs can run without the extra unit. Look for `hermes-typed-kernel` in build decisions. Check the [measurement and limitations](../packages/bundler/native/hermes/PLAN.md#types) before opting in a hot path.

For a standalone optimizer integration, `transform(input, { createOracle, passes, output: "typescript" })` prints TypeScript after the passes. This output has no source map. The app bundler separately emits the mapped JavaScript from the original module. Both plugin adapters accept an optional `onTypedScript` callback for hosts that compile the typed script themselves.

## SIMD float-array loops on Static Hermes

Static Hermes kits with SIMD reserve five read-only global names. Keep `__hyloIsFloatArray`, `__hyloCanUseFloatArray`, `__hyloF32Mask`, `__hyloF64Affine` and `__hyloF64Lerp` free of application bindings.

Mark a top-level loop function with `/** @hyloSimd */` to opt in. The compiler recognizes these forms in modules or strict scripts. Parameter names can vary, and the loop can use `++i` or `i++`. Keep the loop as the function’s only statement.

```js
"use strict";

/** @hyloSimd @hyloTypedFloat */
function select(out, input, count, cutoff, high, low) {
  for (let i = 0; i < count; ++i) out[i] = input[i] > cutoff ? high : low;
}

/** @hyloSimd @hyloTypedFloat */
function affine(out, input, add, count, scale) {
  for (let i = 0; i < count; ++i) out[i] = input[i] * scale + add[i];
}

/** @hyloSimd @hyloTypedFloat */
function lerp(out, outOffset, from, fromOffset, to, toOffset, count, weight) {
  for (let i = 0; i < count; ++i)
    out[outOffset + i] = from[fromOffset + i] + (to[toOffset + i] - from[fromOffset + i]) * weight;
}
```

The compare-and-select kernel uses `Float32Array`. Affine and interpolation kernels use `Float64Array`. The native runtime checks array kinds, backing storage, bounds, scalar types, and overlap before writing. Float32 compare-and-select also requires a finite cutoff representable in Float32. An affine or interpolation kernel can finish a prefix before a NaN result. JavaScript resumes at the first unprocessed element, preserving its original arithmetic and alias behavior.

On kits with typed float support, `@hyloTypedFloat` also lets the compiler build the same loop with real typed array operations. The runtime checks every span and scalar before calling it. When both markers are present, typed code is tried if the native entry is absent or has made no writes. Modules still run their original JavaScript when neither path can run. The kit selects the available features automatically, and `--optimize none` leaves these loops unchanged.

Add `@hyloSimd` to a view function already eligible for `@hyloTyped` to dispatch an exact nested Float64 interpolation loop inside its typed implementation. The input and output must be annotated array parameters, and the count and offsets must be numeric literals or bindings already proved numeric by the scalar analysis. Other statements in the containing function retain their normal typed-kernel behavior.

Add `@hyloTypedFloat` to an eligible `@hyloTyped` view function to use actual typed array operations for proven numeric indexes. On supported kits, the runtime verifies the array views before the typed function runs. Reads still produce `undefined` out of bounds. Stores with an unproven value use typed stores for Numbers and ordinary JavaScript for other values, including `undefined`. Kits without typed float support continue to use the existing `@hyloTyped` implementation.

## Bun

```ts
import { hyloBun } from "hylo-optimizer/bun";

const result = await Bun.build({
  entrypoints: ["src/index.ts"],
  outdir: "dist",
  target: "browser",
  plugins: [hyloBun()],
});
if (!result.success) throw new AggregateError(result.logs, "Build failed");
```

## Programmatic use

```ts
import { transform, simplifyPass } from "hylo-optimizer";
import { createStradaOracle } from "hylo-optimizer/oracle";

const result = transform(
  { fileName: "example.ts", code: "export const answer: number = 6 * 7;" },
  { createOracle: createStradaOracle, passes: [simplifyPass] },
);
console.log(result.code);
console.log(result.decisions);
```

The low-level `transform` API uses the identity pass when omitted. Use `defaultOptimizationPasses` to request the bundlers' default pipeline.

## What the passes assume

The default passes rewrite only what the file itself proves. A declared type is a hint. It can be wrong in a `.d.ts`, behind `any` or after a cast, so no pass rewrites code on the strength of a type alone. When a pass cannot prove a rewrite safe, it skips that site and records why in `result.decisions`.

Three things are taken as given:

- Each file runs as an ES module, a CommonJS module or a function body. Its top-level names are its own. A classic script that shares top-level names with other scripts is not supported.
- A file that uses direct `eval` or `with` is emitted as written. No pass runs on it.
- Nothing is assumed about `Object.prototype` or `Array.prototype`. Code elsewhere may add setters, getters or indexed properties to them.

The last rule costs optimizations. `shape-stabilization` and `command-buffer-sroa` cannot be proven safe when a prototype may hold a setter, so in the default list they apply nowhere. If your program and its dependencies leave the built-in prototypes alone, you can say so:

```ts
import { optimizationPassesAssuming, transform } from "hylo-optimizer";

const passes = optimizationPassesAssuming({ builtinPrototypes: true });
```

`defaultOptimizationPasses` is `optimizationPassesAssuming({})`.

[Optimizer examples and measured results](https://tjw.dev/hylo/optimizer.html) · [Bundler integration](https://tjw.dev/hylo/plugins.html) · [Source and test suite](https://github.com/thejustinwalsh/hylo)

MIT licensed. See LICENSE and ATTRIBUTION.md.
