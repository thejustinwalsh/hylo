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

[Optimizer examples and measured results](https://tjw.dev/hylo/optimizer.html) · [Bundler integration](https://tjw.dev/hylo/plugins.html) · [Source and test suite](https://github.com/thejustinwalsh/hylo)

MIT licensed. See LICENSE and ATTRIBUTION.md.
