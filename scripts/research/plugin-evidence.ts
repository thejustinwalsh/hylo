// Run the real Vite, Rollup and Bun adapters and check their output in Node.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import { rollup, VERSION as rollupVersion } from "rollup";
import { build, version as viteVersion } from "vite";
import ts from "typescript";
import {
  type DecisionRecord,
  simplifyPass,
  type TransformTiming,
  type P2FactExport,
} from "../../packages/core/src/index.ts";
import { hylo, type HyloPluginOptions } from "../../packages/plugin-vite/src/index.ts";
import { hyloBun } from "../../packages/plugin-bun/src/index.ts";

const entry = resolve("benchmarks/workloads/simd-vec4f/sim.ts");
const directory = mkdtempSync(join(tmpdir(), "hylo-bundler-research-"));
const expected = Number(
  execFileSync(
    "node",
    [
      "--input-type=module",
      "-e",
      `import {runSimdVec4f} from ${JSON.stringify(entry)}; console.log(runSimdVec4f());`,
    ],
    { encoding: "utf8", timeout: 10000 },
  ),
);
assert.equal(expected, 459736.60932793096);

const sampleCode = (code: string) => {
  const lines = code.split("\n");
  const start = lines.findIndex((line) => line.includes("for (let s ="));
  const last = lines.findIndex((line, i) => i > start && line.includes("return acc;"));
  assert.ok(start >= 0 && last > start, "Bundle must expose the workload loop");
  return lines.slice(start, last).join("\n");
};

const loops = 4096 * 64;
const workload = {
  name: "four-component vectors",
  loops,
  originalConstructions: loops * 4,
  expected,
};
const method = { pairs: 3, warmup: 18, samples: 8, callsPerSample: 6 };
const checksum = (code: string) => createHash("sha256").update(code).digest("hex");
const median = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return (
    (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2
  );
};

const adapters = {
  vite: async (options?: HyloPluginOptions) => {
    const output = await build({
      configFile: false,
      publicDir: false,
      envFile: false,
      logLevel: "silent",
      plugins: options ? [hylo(options)] : [],
      build: {
        target: "es2020",
        write: false,
        minify: false,
        lib: { entry, formats: ["es"], fileName: "vector" },
      },
    });
    const result = Array.isArray(output) ? output[0] : output;
    if (!result || !("output" in result)) throw Error("Expected Vite JS output");
    const chunk = result.output.find((value) => value.type === "chunk");
    assert.ok(chunk);
    return chunk.code;
  },
  bun: async (options?: HyloPluginOptions) => {
    const result = await Bun.build({
      entrypoints: [entry],
      target: "node",
      format: "esm",
      plugins: options ? [hyloBun(options)] : [],
    });
    if (!result.success) throw new AggregateError(result.logs, "Bun build failed");
    return result.outputs[0]!.text();
  },
  rollup: async (options?: HyloPluginOptions) => {
    const vanilla = {
      name: "typed-source",
      transform(code: string) {
        return {
          code: ts.transpile(code, {
            target: ts.ScriptTarget.ESNext,
            module: ts.ModuleKind.ESNext,
          }),
          map: null,
        };
      },
    };
    const bundle = await rollup({
      input: entry,
      plugins: options ? [hylo(options), vanilla] : [vanilla],
    });
    try {
      const {
        output: [chunk],
      } = await bundle.generate({ format: "esm" });
      return chunk.code;
    } finally {
      await bundle.close();
    }
  },
};

const results = {} as Record<string, unknown>;
const gcResults = {
  original: [] as Array<{ count: number; pauseMs: number }>,
  optimized: [] as Array<{ count: number; pauseMs: number }>,
};
try {
  for (const [name, bundler] of Object.entries(adapters)) {
    const decisions: DecisionRecord[] = [];
    const original = await bundler();
    const optimized = await bundler({ onDecisions: (_, rows) => decisions.push(...rows) });
    const applied = decisions.filter((decision) => decision.status === "applied");
    const scratch = applied.filter((decision) => decision.optimization === "scratch-elision");
    assert.equal(scratch.length, 4, name + " scratch-elision sites");
    const before = sampleCode(original);
    const after = sampleCode(optimized);
    assert.match(before, /const a = \{/);
    assert.doesNotMatch(after, /const [abcd] = \{/);
    const variant = { original, optimized };
    const filenames = Object.fromEntries(
      Object.entries(variant).map(([key, code]) => {
        const file = join(directory, name + "-" + key + ".mjs");
        // Use the actual bundle as a module and test its public exported function.
        writeFileSync(
          file,
          code +
            `
const expected = ${expected};
let total = 0;
const times = [];
function repeat(n) {
  for (let i = 0; i < n; i++) {
    const result = runSimdVec4f();
    if (result !== expected) throw Error("Checksum drift: " + result);
    total += result;
  }
}
repeat(${method.warmup});
for (let i = 0; i < ${method.samples}; i++) {
  const start = performance.now();
  repeat(${method.callsPerSample});
  times.push((performance.now() - start) / ${method.callsPerSample});
}
console.log(JSON.stringify({ result: expected, times, total }));
`,
        );
        return [key, file];
      }),
    );
    const samples = { original: [] as number[], optimized: [] as number[] };
    // Alternate order; independent Node processes warm up their own JIT.
    for (let pair = 0; pair < method.pairs; pair++) {
      for (const kind of pair % 2
        ? (["optimized", "original"] as const)
        : (["original", "optimized"] as const)) {
        const run = JSON.parse(
          execFileSync("node", [filenames[kind]!], { encoding: "utf8", timeout: 10000 }),
        );
        assert.equal(run.result, expected);
        assert.equal(run.times.length, method.samples);
        samples[kind].push(...run.times);
      }
    }
    // For one actual bundler output, observe collection events using Node's interpreter.
    if (name === "vite") {
      const gcFiles = Object.fromEntries(
        Object.entries(variant).map(([key, code]) => {
          const file = join(directory, "gc-" + key + ".mjs");
          writeFileSync(
            file,
            code +
              `
import { PerformanceObserver } from "node:perf_hooks";
function checked() {
  const value = runSimdVec4f();
  if (value !== ${expected}) throw Error("Checksum drift: " + value);
}
for (let i=0; i<2; i++) checked();
const gc = [];
const observer = new PerformanceObserver(list => {
  for (const entry of list.getEntries()) gc.push({start: entry.startTime, duration: entry.duration});
});
observer.observe({entryTypes:["gc"]});
const start=performance.now();
for (let i=0; i<8; i++) checked();
const end=performance.now();
await new Promise(resolve => setTimeout(resolve, 50));
observer.disconnect();
const events=gc.filter(event => event.start >= start && event.start < end);
console.log(JSON.stringify({count:events.length, pauseMs:events.reduce((sum,event)=>sum+event.duration,0)}));
`,
          );
          return [key, file];
        }),
      );
      for (let pair = 0; pair < 3; pair++) {
        for (const kind of pair % 2
          ? (["optimized", "original"] as const)
          : (["original", "optimized"] as const)) {
          const row = JSON.parse(
            execFileSync("node", ["--jitless", gcFiles[kind]!], {
              encoding: "utf8",
              timeout: 30000,
            }),
          );
          assert.ok(Number.isInteger(row.count) && row.count > 0 && Number.isFinite(row.pauseMs));
          gcResults[kind].push(row);
        }
      }
    }
    results[name] = {
      applied: applied.reduce(
        (counts, row) => ({ ...counts, [row.optimization]: (counts[row.optimization] ?? 0) + 1 }),
        {} as Record<string, number>,
      ),
      scratchSites: scratch.length,
      originalBytes: Buffer.byteLength(original),
      optimizedBytes: Buffer.byteLength(optimized),
      originalDigest: checksum(original),
      optimizedDigest: checksum(optimized),
      before,
      after,
      timing: { original: median(samples.original), optimized: median(samples.optimized), samples },
    };
  }

  // Trace an original TypeScript source position through the actual Rollup bundle.
  const virtualFile = resolve("source-map-example.ts");
  const typedSource = [
    "function add(value: number) {",
    "  return value + (6 * 7);",
    "}",
    "(globalThis as any).fn = add;",
  ].join("\n");
  const sourceMapInputs = [2, -0, -1, 2.5, Infinity, NaN, "", "hylo", true, false, null, undefined];
  const decisions: DecisionRecord[] = [];
  const timings: TransformTiming[] = [];
  const facts: P2FactExport[] = [];
  const callbackIds: string[] = [];
  const bundle = await rollup({
    input: "entry.ts",
    plugins: [
      { name: "virtual-source", resolveId: () => virtualFile + "?t=42", load: () => typedSource },
      hylo({
        passes: [simplifyPass],
        strategy: "fixpoint",
        maxRounds: 0,
        onDecisions: (name, rows) => {
          callbackIds.push(name);
          decisions.push(...rows);
        },
        onTimings: (name, timing) => {
          callbackIds.push(name);
          timings.push(timing);
        },
        onP2Facts: (name, packet) => {
          callbackIds.push(name);
          facts.push(packet);
        },
      }),
    ],
  });
  let maps;
  try {
    const {
      output: [chunk],
    } = await bundle.generate({ format: "iife", sourcemap: true });
    const typedReturn = "return value";
    const line = chunk.code.split("\n").findIndex((line) => line.includes(typedReturn));
    assert.ok(line >= 0);
    const column = chunk.code.split("\n")[line]!.indexOf("value");
    const original = originalPositionFor(new TraceMap(chunk.map!.toString()), {
      line: line + 1,
      column,
    });
    assert.equal(original.line, 2);
    assert.equal(original.column, 9);
    assert.deepEqual(chunk.map!.sourcesContent, [typedSource]);
    assert.ok(callbackIds.every((id) => id === virtualFile + "?t=42"));
    assert.equal(decisions.length, 1);
    assert.equal(timings[0]!.rounds.length, 1);
    assert.deepEqual(facts[0]!.totals, { candidates: 1, applied: 1, skipped: 0 });
    // Node compares the delivered bundle against its own TS stripping for typed and untyped inputs.
    const originalSource = join(directory, "source.ts");
    const bundleSource = join(directory, "bundle.mjs");
    writeFileSync(originalSource, typedSource);
    writeFileSync(bundleSource, chunk.code);
    const checks = JSON.parse(
      execFileSync(
        "node",
        [
          "--input-type=module",
          "-e",
          `const originals = [2, -0, -1, 2.5, Infinity, NaN, "", "hylo", true, false, null, undefined];
       await import(${JSON.stringify(originalSource)}); const before = globalThis.fn;
       await import(${JSON.stringify(bundleSource)}); const after = globalThis.fn;
       console.log(JSON.stringify({ matched: originals.filter(x => Object.is(before(x), after(x))).length }));`,
        ],
        { encoding: "utf8", timeout: 10000 },
      ),
    );
    assert.equal(checks.matched, sourceMapInputs.length);
    maps = {
      input: typedSource,
      output: chunk.code.trimEnd(),
      generated: { line: line + 1, column },
      original: { line: original.line, column: original.column },
      sourceContentPreserved: true,
      inputsMatched: checks.matched,
      callbackId: "source-map-example.ts?t=42",
      optimization: decisions[0]!.optimization,
      decisionSite: { line: decisions[0]!.site.line, column: decisions[0]!.site.column },
      rounds: timings[0]!.rounds.length,
      totals: facts[0]!.totals,
    };
  } finally {
    await bundle.close();
  }

  // Bun resolves in-memory sources itself; excluded TS and JSX go to its normal loaders.
  const files = {
    "ignored.ts": "// @hylo-ignore\nconst n: number = 7; console.log(n);",
    "widget.tsx":
      "/** @jsxRuntime classic */\n/** @jsx h */\nfunction h(tag: string) {return tag;} console.log(<section />);",
    "message.ts": new TextEncoder().encode("const value: number = 21 * 2; console.log(value);"),
    "excluded.ts": "console.log(12 * 3);",
  };
  const transformed: string[] = [];
  const scopeRows: DecisionRecord[] = [];
  const bun = await Bun.build({
    entrypoints: Object.keys(files),
    files,
    target: "node",
    plugins: [
      hyloBun({
        config: { exclude: ["**/excluded.ts", "excluded.ts"] },
        passes: [simplifyPass],
        onTimings: (id) => transformed.push(id),
        onDecisions: (_, rows) => scopeRows.push(...rows),
      }),
    ],
  });
  assert.ok(bun.success);
  const outputs = await Promise.all(
    bun.outputs.map(async (output) =>
      execFileSync("node", ["--input-type=module", "-"], {
        input: await output.text(),
        encoding: "utf8",
        timeout: 5000,
      }).trim(),
    ),
  );
  assert.deepEqual(transformed, ["message.ts"]);
  assert.deepEqual(outputs.sort(), ["36", "42", "7", "section"]);
  const scope = {
    transformed,
    delegated: ["ignored.ts", "widget.tsx", "excluded.ts"],
    outputs,
    decision: { optimization: scopeRows[0]?.optimization, status: scopeRows[0]?.status },
  };

  // Check pass selection through a real in-memory Bun build, even if the host also folds.
  const selected = [];
  for (const passes of [[], [simplifyPass]]) {
    const rows: DecisionRecord[] = [];
    const result = await Bun.build({
      entrypoints: ["policy.ts"],
      files: { "policy.ts": "const answer: number = 6 * 7; console.log(answer);" },
      target: "node",
      plugins: [hyloBun({ passes, onDecisions: (_, records) => rows.push(...records) })],
    });
    assert.ok(result.success);
    const output = execFileSync("node", ["--input-type=module", "-"], {
      input: await result.outputs[0]!.text(),
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    assert.equal(output, "42");
    selected.push({
      passes: passes.length,
      applied: rows.filter((row) => row.status === "applied").map((row) => row.optimization),
      output,
    });
  }
  assert.deepEqual(
    selected.map((row) => row.applied),
    [[], ["constant-fold"]],
  );
  const environment = {
    cpu: cpus()[0]?.model ?? "unknown",
    platform: platform(),
    arch: arch(),
    node: execFileSync("node", ["--version"], { encoding: "utf8" }).trim(),
    bun: Bun.version,
    vite: viteVersion,
    rollup: rollupVersion,
  };
  writeFileSync(
    "benchmarks/workloads/plugin-research/reference.json",
    JSON.stringify(
      {
        environment,
        method,
        workload,
        results,
        gc: {
          bundler: "vite",
          method: { pairs: 3, warmup: 2, calls: 8, flags: ["--jitless"] },
          results: gcResults,
        },
        maps,
        scope,
        selected,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    JSON.stringify(
      {
        environment,
        workload,
        results: Object.fromEntries(
          Object.entries(results).map(([k, r]) => [k, (r as any).timing]),
        ),
        maps: maps.original,
        scope,
        selected,
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
