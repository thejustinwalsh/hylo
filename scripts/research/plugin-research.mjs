import { readFileSync } from "node:fs";

const reference = "benchmarks/workloads/plugin-research/reference.json";
const data = JSON.parse(readFileSync(reference, "utf8"));
const source = "scripts/research/plugin-evidence.ts";
const { workload, results, environment, method, maps, scope, selected, gc } = data;
const count = (value) => value.toLocaleString("en-US");
const json = (value) => JSON.stringify(value, null, 2);
const median = (values) => {
  const ordered = values.slice().sort((a, b) => a - b);
  return (
    (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.floor(ordered.length / 2)]) / 2
  );
};
const entry = (
  id,
  title,
  description,
  input,
  output,
  impact,
  detail,
  inLabel,
  outLabel,
  exampleSource = source,
) => ({
  id,
  title,
  description,
  input,
  output,
  impact,
  detail,
  inLabel,
  outLabel,
  source: exampleSource,
  reference,
});

export const pluginResearch = [
  entry(
    "bundled-vectors",
    "Remove temporary vectors during an ordinary build",
    "An application can keep the TypeScript vector objects used to express its arithmetic. The Vite, Rollup and Bun adapters run Hylo's JavaScript optimization pipeline before the bundler emits the application.",
    results.vite.before,
    results.vite.after,
    `${count(workload.originalConstructions)} vector-record constructions eliminated per execution`,
    `The actual Vite bundle contains the same 262,144 loop iterations and rounded arithmetic, but the four record literals become scalar locals. All three bundlers recorded four scratch-elision applications, and every measured execution returned ${workload.expected}. The count refers to source-level constructions in this workload.`,
    "Vite output without Hylo (loop excerpt)",
    "Vite output with Hylo (loop excerpt)",
    "benchmarks/workloads/simd-vec4f/sim.ts",
  ),
  entry(
    "build-adapters",
    "Use the same optimizer in three bundlers",
    "Hylo plugs into the module transformation stage of Vite or Rollup, and the file-loading stage of Bun. Each receives the original module before final bundle emission.",
    `// Vite or Rollup
import { hylo } from "hylo-optimizer/vite";
const plugins = [hylo()];

// Bun
import { hyloBun } from "hylo-optimizer/bun";
await Bun.build({
  entrypoints: ["src/index.ts"],
  target: "browser",
  plugins: [hyloBun()],
});`,
    json(
      Object.fromEntries(
        Object.entries(results).map(([name, row]) => [
          name,
          {
            scratchElisionSites: row.scratchSites,
            unminifiedBytes: { original: row.originalBytes, hylo: row.optimizedBytes },
            medianNodeMs: {
              original: Number(row.timing.original.toFixed(3)),
              hylo: Number(row.timing.optimized.toFixed(3)),
            },
            result: workload.expected,
          },
        ]),
      ),
    ),
    "Three bundler integrations, four applied optimization sites in each",
    `The recorded results compare ordinary no-plugin builds with the default Hylo pipeline, then execute the exported workload in Node. Each time is a median of ${method.pairs * method.samples} samples per variant on ${environment.cpu}, Node ${environment.node}; each sample averages ${method.callsPerSample} executions after ${method.warmup} warmup calls. Unminified size and timing depend on host emission and workload.`,
    "Plugin setup",
    "Recorded bundle results",
  ),
  entry(
    "typed-source-maps",
    "Trace optimized output to the typed source",
    "The Vite/Rollup transform returns a source map along with the rewritten module. This keeps the original source position available as other plugins and the final bundler change the generated code.",
    maps.input,
    maps.output,
    `Generated line ${maps.generated.line}, column ${maps.generated.column} → source line ${maps.original.line}, column ${maps.original.column}`,
    `The actual Rollup map resolves the value operand in the folded expression back to the original TypeScript. The map retains the exact original source content. The source and bundle also returned equal results for ${maps.inputsMatched} Node inputs including numbers, strings, booleans, null and undefined. Columns are zero-based.`,
    "Original TypeScript",
    "Rollup bundle with Hylo",
  ),
  entry(
    "module-ownership",
    "Limit optimization to selected modules",
    "Some files need the host bundler's ordinary loader. Select files by include or exclude globs, or mark a file with an ignore directive. TSX, declaration files and asset requests have their own host paths. Dependencies require opt-in.",
    `import { hyloBun } from "hylo-optimizer/bun";
import { simplifyPass } from "hylo-optimizer";

await Bun.build({
  entrypoints: ["ignored.ts", "widget.tsx",
                "message.ts", "excluded.ts"],
  files: {
    "ignored.ts": "// @hylo-ignore\\nconst n: number = 7; console.log(n);",
    "widget.tsx": "/** @jsxRuntime classic */\\n/** @jsx h */\\n" +
      "function h(tag: string) { return tag; } console.log(<section />);",
    "message.ts": new TextEncoder().encode(
      "const value: number = 21 * 2; console.log(value);"
    ),
    "excluded.ts": "console.log(12 * 3);",
  },
  plugins: [hyloBun({
    config: { exclude: ["**/excluded.ts", "excluded.ts"] },
    passes: [simplifyPass],
    onTimings: id => console.log(id),
  })],
  target: "node",
});`,
    json(scope),
    `${scope.transformed.length} module optimized; ${scope.delegated.length} passed to ordinary loaders`,
    "This Bun build uses in-memory source overrides, including a byte buffer. Only the eligible message module reaches Hylo. Node executes all four generated outputs successfully. The adapters also support per-dependency opt-in and application-wide scoping.",
    "Bun build with module exclusions",
    "Recorded transform and output summary",
  ),
  entry(
    "select-passes",
    "Choose optimization passes for controlled experiments",
    "Use the same bundler and program with a chosen pass list. Decision callbacks identify what the selected pipeline changed, even when the bundler makes its own transformations.",
    `import { hyloBun } from "hylo-optimizer/bun";
import { simplifyPass } from "hylo-optimizer";

for (const passes of [[], [simplifyPass]]) {
  await Bun.build({
    entrypoints: ["policy.ts"],
    files: { "policy.ts": "const answer: number = 6 * 7; console.log(answer);" },
    target: "node",
    plugins: [hyloBun({
      passes,
      onDecisions: (_, rows) => console.log(rows),
    })],
  });
}`,
    json(selected),
    "Zero applied Hylo passes with an empty list; one constant fold with simplifyPass",
    "Both emitted builds printed 42 in Node. The comparison controls Hylo's selected pass list; the bundler retains its ordinary emission behavior.",
    "Build configuration",
    "Recorded pass applications and output",
  ),
  entry(
    "compiler-observability",
    "Receive decisions, timings and compiler facts",
    "Every module callback carries the host module ID. A tool can use original source spans to correlate transformations with build diagnostics, inspect proof decisions, and choose a scheduling bound.",
    `import { hylo } from "hylo-optimizer/vite";
import { simplifyPass } from "hylo-optimizer";

hylo({
  passes: [simplifyPass],
  strategy: "fixpoint",
  maxRounds: 0,
  onDecisions: (id, rows) => console.log(id, rows),
  onTimings: (id, timing) => console.log(id, timing),
  onP2Facts: (id, packet) => console.log(id, packet),
});`,
    json({
      moduleId: maps.callbackId,
      optimization: maps.optimization,
      sourceSite: maps.decisionSite,
      rounds: maps.rounds,
      totals: maps.totals,
    }),
    "One candidate, one applied decision and one recorded round",
    "The same checked Rollup build retains the original query suffix in all three callbacks. The decision refers to the real TypeScript file and locates the constant expression before transformation.",
    "Vite/Rollup plugin options",
    "Recorded compiler diagnostics",
  ),
];

export function pluginHero() {
  const original = median(gc.results.original.map((row) => row.count));
  const optimized = median(gc.results.optimized.map((row) => row.count));
  const reduction = Math.round((1 - optimized / original) * 100);
  const originalPause = median(gc.results.original.map((row) => row.pauseMs));
  const optimizedPause = median(gc.results.optimized.map((row) => row.pauseMs));
  return `<figure class="vector-comparison">
    <figcaption class="chart-heading">Vite vector workload</figcaption>
    <div class="chart-result compact"><strong>${count(workload.originalConstructions)}</strong><span>temporary vector constructions removed per run</span></div>
    <div class="bar-label"><span>Vite baseline</span><strong>${count(original)} GC events</strong></div>
    <div class="comparison-track"><div class="comparison-bar before" style="width:100%"></div></div>
    <div class="bar-label"><span>Vite with Hylo</span><strong>${count(optimized)} GC events</strong></div>
    <div class="comparison-track"><div class="comparison-bar after" style="width:${(100 * optimized) / original}%"></div></div>
    <div class="chart-result compact"><strong>${(results.bun.timing.original / results.bun.timing.optimized).toFixed(1)}× faster</strong><span>Bun bundle execution in Node, ${results.bun.timing.original.toFixed(2)} ms → ${results.bun.timing.optimized.toFixed(2)} ms</span></div>
    <div class="chart-note">${reduction}% fewer observed collections. Median cumulative GC pause time ${originalPause.toFixed(2)} ms → ${optimizedPause.toFixed(2)} ms across eight executions. Node ${environment.node.slice(1)} --jitless, ${environment.cpu}, three process pairs.</div>
    <a class="chart-link" href="https://github.com/thejustinwalsh/hylo/blob/HEAD/${reference}">All bundler and GC measurements ↗</a>
  </figure>`;
}
