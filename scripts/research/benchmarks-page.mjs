import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { input, variants, workload } from "./reuse-workload.mjs";
import { reusePerformance as reuse, reuseEvidencePath } from "./reuse-evidence.mjs";
import {
  performance as vector,
  gcPerformance as vectorGc,
  evidencePath,
  gcEvidencePath,
} from "./vector-evidence.mjs";
import { vectorExample } from "./optimizations.mjs";

const repo = "https://github.com/thejustinwalsh/hylo";
const count = (n) => n.toLocaleString("en-US");
const ms = (n) => n.toFixed(2);
const read = (path) => readFileSync(path, "utf8");
const evidence = (path) => JSON.parse(read(path));
const src = (path, start, end) => {
  const text = read(path);
  const first = text.indexOf(start);
  const last = text.indexOf(end, first);
  assert.ok(first >= 0 && last > first, path);
  return text.slice(first, last).trimEnd();
};
const syntheticPath = "benchmarks/synthetic/reference.json";
const synthetic = evidence(syntheticPath);
assert.equal(synthetic.workloads.length, 10);

const nativePath = "benchmarks/workloads/native-research/reference.json";
const native = evidence(nativePath);
const nativePairs = Object.values(native.results).filter((row) => row.results.length > 0);
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const percentile = (values, p) =>
  [...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1];
const summarize = (samples) => ({
  samples: samples.length,
  medianMs: Number(median(samples).toFixed(3)),
  p95Ms: Number(percentile(samples, 0.95).toFixed(3)),
});
const batches = evidence(evidencePath).batches;
const timingSummary = Object.fromEntries(
  ["original", "hylo"].map((key) => [
    key,
    summarize(batches.flatMap((batch) => batch.runs[key].flatMap((run) => run.times))),
  ]),
);
const timingData = nativePairs.map((row) => ({
  workload: row.id,
  checksum: row.actual,
  nodeMs: Number(median(row.results.map((r) => r.nodeMs)).toFixed(3)),
  nativeMs: Number(median(row.results.map((r) => r.nativeMs)).toFixed(3)),
}));
const gcData = [
  {
    workload: "scratch-reuse",
    collections: { original: reuse.original, hylo: reuse.hylo },
    totalPauseMs: { original: Number(ms(reuse.originalPause)), hylo: Number(ms(reuse.hyloPause)) },
  },
  {
    workload: "vector",
    collections: { original: vectorGc.originalCollections, hylo: vectorGc.hyloCollections },
    totalPauseMs: {
      original: Number(ms(vectorGc.originalPause)),
      hylo: Number(ms(vectorGc.hyloPause)),
    },
  },
];
const pluginPath = "benchmarks/workloads/plugin-research/reference.json";
const plugin = evidence(pluginPath);
const pluginTiming = Object.fromEntries(
  Object.entries(plugin.results).map(([name, row]) => [
    name,
    {
      result: plugin.workload.expected,
      originalMs: Number(row.timing.original.toFixed(3)),
      hyloMs: Number(row.timing.optimized.toFixed(3)),
      samplesPerVariant: row.timing.samples.original.length,
    },
  ]),
);
const shaderPath = "benchmarks/workloads/shader-research/reference.json";
const shader = evidence(shaderPath).shaderCases;
const shaderData = ["separate", "shared"].map((key) => ({
  graph: key,
  bytes: shader[key].bytes,
  multiplies: shader[key].ops.FMul,
  sineOperations: shader[key].ops["GL.Sin"],
}));
const vectorWorkload = vectorExample.input;
const gcRunner = "scripts/research/interpreter-gc.mjs";
const timingRunner = "scripts/research/vector-benchmark.mjs";
const nativeRunner = "scripts/research/native-evidence.ts";
const shaderRunner = "scripts/research/shader-evidence.ts";
const entry = (
  id,
  title,
  description,
  impact,
  detail,
  input,
  output,
  inLabel,
  outLabel,
  source,
  reference,
) => ({
  id,
  title,
  description,
  impact,
  detail,
  input,
  output,
  inLabel,
  outLabel,
  source,
  reference,
});

export const benchmarkResearch = [
  entry(
    "scratch-gc",
    "Scratch object reuse and garbage collection",
    "A temporary point is passed to a read-only helper on each iteration. Hylo moves its construction before the loop and reuses the same object.",
    `${count(workload.originalConstructions)} source constructions become one · ${reuse.collectionReduction}% fewer GC collections`,
    `The median collection count falls from ${reuse.original} to ${reuse.hylo} over eight executions, with ${reuse.pauseReduction}% less observed total GC pause time. Every result matches ${workload.expected}. The experiment uses Node --jitless on ${reuse.environment.cpu}.`,
    input,
    variants.hylo.trimEnd(),
    "TypeScript source",
    "Hylo-emitted JavaScript",
    "benchmarks/workloads/hoist-reuse/sim.ts",
    reuseEvidencePath,
  ),
  entry(
    "vector-time",
    "Vector scalar replacement",
    "A 4,096-vector workload runs 64 steps using four intermediate records per iteration. Compare identity emission with the scratch-elision pass.",
    `${count(vector.objectConstructions)} object constructions removed · ${vector.reduction}% less median execution time`,
    `Node with its normal JIT takes ${ms(vector.original)} ms before and ${ms(vector.hylo)} ms after. All executions match the same floating-point result ${vector.expected}.`,
    vectorWorkload,
    vectorExample.output,
    "TypeScript loop body",
    "Hylo-emitted JavaScript",
    "benchmarks/workloads/simd-vec4f/sim.ts",
    evidencePath,
  ),
  entry(
    "gc-observation",
    "Garbage-collection observations",
    "The benchmark harness observes GC events during the timed loop in isolated Node processes. It retains the collection count, total pause time and execution duration of every sample.",
    `${reuse.collectionReduction}% fewer collections for scratch reuse · ${vectorGc.collectionReduction}% fewer for vector arithmetic`,
    "Both workloads use Node --jitless with three process pairs, two warm-up executions and eight measured executions per process. These collection and pause figures are medians of process totals.",
    src(
      gcRunner,
      "const observer = new PerformanceObserver",
      "console.log(JSON.stringify",
    ).replaceAll("${samples}", "8"),
    JSON.stringify(gcData, null, 2),
    "Measurement code excerpt",
    "Recorded median process totals",
    gcRunner,
    reuseEvidencePath,
  ),
  entry(
    "timing-distribution",
    "Timing distributions",
    "The timing runner alternates the two compiled variants, gives each a fresh Node process and checks every execution after warm-up.",
    `${vector.samples} timing samples per variant · ${vector.callsPerSample} calls per sample`,
    `Each timing sample averages eight executions. Median and 95th-percentile sample means summarize both the typical and slower observations. Compilation and process startup are outside the timed interval.`,
    src(timingRunner, "repeat(${warmup});", "console.log(JSON.stringify")
      .replaceAll("${warmup}", String(batches[0].method.warmup))
      .replaceAll("${samples}", String(batches[0].method.samples))
      .replaceAll("${callsPerSample}", String(vector.callsPerSample)),
    JSON.stringify(timingSummary, null, 2),
    "Measured-loop code excerpt",
    "Sample mean distribution (ms)",
    timingRunner,
    evidencePath,
  ),
  entry(
    "bundler-runtime",
    "Compare emitted bundler builds",
    "Each adapter is run on the same TypeScript vector workload with its normal emission path and with Hylo’s default passes. The runner executes both exported programs in Node.",
    `3 bundlers · ${count(plugin.workload.originalConstructions)} vector constructions eliminated per run in each`,
    `Vite, Rollup and Bun each apply scratch elision at four sites. Samples average ${plugin.method.callsPerSample} calls after ${plugin.method.warmup} warm-up calls, in ${plugin.method.pairs} alternating process pairs. The result figures measure runtime of emitted code; the build duration is outside the interval.`,
    src(
      "scripts/research/plugin-evidence.ts",
      "    const decisions: DecisionRecord[]",
      "    const variant =",
    ),
    JSON.stringify(pluginTiming, null, 2),
    "Bundle comparison code excerpt",
    "Median Node execution time (ms)",
    "scripts/research/plugin-evidence.ts",
    pluginPath,
  ),
  entry(
    "native-timing",
    "Native execution and Node comparison",
    "The native runner compiles the same TypeScript source to an executable, checks its integer result with Node and records repeated-entry timing for three workloads.",
    `${nativePairs.length} workload timing comparisons · ${Object.values(native.results).length} native checksum probes`,
    "The xoshiro benchmark exercises an explicit native RNG intrinsic. Streaming records exercise layout and vectorization, and frame-local arrays exercise arena reuse. Node warms up before timing. Native includes amortized process startup; compilation is excluded.",
    src(nativeRunner, "    const start = performance.now();", "  const threads =").trimStart(),
    JSON.stringify(timingData, null, 2),
    "Native timing and checksum check",
    "Median time per entry (ms)",
    nativeRunner,
    nativePath,
  ),
  entry(
    "parallel-parity",
    "Worker-count parity",
    "When a loop is dispatched across workers, the runner executes the same compiled program with one, two and four worker threads and checks the checksum against Node.",
    `The same checksum at ${native.results.parallel.threads.map((t) => t.threads).join(", ")} workers`,
    "The benchmark checks 4,096 independent cell updates over 128 simulation steps. This measures result parity across worker configurations. Timing crossover depends on the workload and machine.",
    src(nativeRunner, "  const threads =", "  const record ="),
    JSON.stringify(native.results.parallel.threads, null, 2),
    "Worker-count test code",
    "Recorded integer results",
    nativeRunner,
    nativePath,
  ),
  entry(
    "shader-operations",
    "GPU code size and arithmetic counts",
    "Shader measurements count operations in the emitted fragment module and validate the compiled binary. Two equivalent graphs show the effect of sharing a single wave expression.",
    `${shader.separate.bytes} → ${shader.shared.bytes} byte SPIR-V · 6 → 2 multiply and sine operations`,
    "Both binaries pass spirv-val. The counts are from Hylo’s emitted modules before driver optimization. GPU frame time and rendering parity need actual device experiments.",
    shader.shared.source,
    JSON.stringify(shaderData, null, 2),
    "TSL source",
    "Measured artifact sizes and operations",
    shaderRunner,
    shaderPath,
  ),
  entry(
    "synthetic-reference",
    "Fixed numeric reference workloads",
    "The reference runner executes each synthetic TypeScript kernel in a separate Node process and compares the entire printed result. The recurrence below illustrates why the last decimal digit matters.",
    `${synthetic.workloads.length} original workload results match · ${synthetic.malformedOutputsRejected} malformed outputs rejected`,
    "The suite covers arithmetic, arrays, recursion, object construction and JSON using fixed inputs from the Perry suite. These are Node reference checks for future compiler comparisons.",
    read("benchmarks/synthetic/loop_data_dependent.ts").trimEnd(),
    synthetic.workloads.join("\n"),
    "TypeScript workload",
    "Verified Node reference outputs",
    "benchmarks/check-synthetic.ts",
    syntheticPath,
  ),
];

export function benchmarkComparison() {
  const bar = (label, value, style) =>
    `<div class="bar-label"><span>${label}</span><strong>${count(value)}</strong></div>
    <div class="comparison-track"><div class="comparison-bar ${style}" style="width:${(100 * value) / reuse.original}%"></div></div>`;
  return `<figure class="vector-comparison">
    <figcaption class="chart-heading">Scratch reuse and garbage collection</figcaption>
    <div class="chart-result compact"><strong>${reuse.collectionReduction}%</strong><span>fewer collections</span></div>
    ${bar("Original JS", reuse.original, "before")}
    ${bar("Hylo JS", reuse.hylo, "after")}
    <div class="allocation-result"><strong>${count(workload.originalConstructions - 1)}</strong><span>point constructions removed per execution</span></div>
    <div class="gc-results"><strong>${reuse.pauseReduction}% less time in GC pauses</strong><span>${ms(reuse.originalPause)} ms to ${ms(reuse.hyloPause)} ms over eight executions</span></div>
    <p class="chart-note">Node ${reuse.environment.node} --jitless on ${reuse.environment.cpu}. Three process pairs, two warm-up runs per process. Median totals.</p>
    <a class="chart-link" href="${repo}/blob/HEAD/${reuseEvidencePath}">Raw measurements ↗</a>
  </figure>`;
}

const lead = benchmarkResearch[0];
export const benchmarksPage = {
  id: "benchmarks",
  nav: "Benchmarks",
  title: "Compiler benchmarks",
  intro:
    "A reproducible measurement suite for compiler experiments. Run fixed TypeScript workloads across original JavaScript, Hylo’s emitted JavaScript and native compilation. Compare exact results, allocations, operation counts, garbage collection and execution time.",
  demo: lead.title,
  demoId: lead.id,
  inLabel: lead.inLabel,
  outLabel: lead.outLabel,
  prompt: lead.description,
  cases: [
    {
      label: lead.title,
      input: lead.input,
      output: lead.output,
      result: lead.impact,
      why: lead.detail,
      highlight: /const point|magnitude2\(point\)/,
      mark: /__hylo_h0/,
    },
  ],
  research: benchmarkResearch,
  researchTitle: "Benchmark workloads and measurements",
  finding: "Reproducible comparisons",
  facts: [
    "The suite uses fixed inputs and checks results before interpreting performance. Source-level constructions count object expressions in the program. Actual heap behavior is captured separately through GC observations.",
    "Native and JavaScript timing results refer to different execution methods and workloads. Every result links to the source, raw records, machine and measurement method. Shader artifact size and operation counts are available independently of timing.",
    "Perry’s synthetic benchmark ports retain the upstream MIT notice and fixed input sizes.",
  ],
  try: "Run the scratch-reuse GC benchmark",
  requires:
    "Use Bun 1.3.14 and Node 26.9.0. Run on a quiet machine. The runner creates temporary programs, checks each result and prints JSON with samples and GC measurements.",
  cmd: "bun run bootstrap\nnode scripts/research/reuse-gc-benchmark.mjs",
  links: [
    ["benchmarks/README.md", "All workloads and reproduction commands"],
    ["benchmarks/workloads/hoist-reuse/README.md", "Scratch reuse methodology"],
    ["benchmarks/workloads/simd-vec4f/README.md", "Vector methodology"],
    ["benchmarks/workloads/native-research/README.md", "Native workloads and timing"],
    ["benchmarks/workloads/shader-research/README.md", "Shader code size and operation counts"],
    ["scripts/research/synthetic-evidence.mjs", "Reproduce the synthetic reference observations"],
    ["benchmarks/check-synthetic.test.ts", "Reference checker tests"],
  ],
  investigation:
    "Measure a representative hot loop from your application. Share exact results, allocation or operation counts, latency distributions and the original and emitted code. GPU and native runtime measurements on slower devices are particularly useful.",
};
