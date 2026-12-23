// Copy to scripts/research/benchmarks-page.mjs and import both exports in the generator.
import { input, variants, workload } from "./reuse-workload.mjs";
import { reusePerformance as reuse, reuseEvidencePath } from "./reuse-evidence.mjs";
import {
  performance as vector,
  gcPerformance as vectorGc,
  evidencePath,
  gcEvidencePath,
} from "./vector-evidence.mjs";

const repo = "https://github.com/thejustinwalsh/hylo";
const source = (path, label) =>
  `<a class="chart-link" href="${repo}/blob/HEAD/${path}">${label} ↗</a>`;
const count = (n) => n.toLocaleString("en-US");
const ms = (n) => n.toFixed(2);

// Use this in hero(page) for benchmarks instead of the shared vectorComparison().
export function benchmarkComparison() {
  const max = Math.max(reuse.original, reuse.hylo);
  const bar = (
    label,
    value,
    style,
  ) => `<div class="bar-label"><span>${label}</span><strong>${count(value)}</strong></div>
    <div class="comparison-track"><div class="comparison-bar ${style}" style="width:${((100 * value) / max).toFixed(2)}%"></div></div>`;
  return `<figure class="vector-comparison">
    <figcaption class="chart-heading">Scratch reuse · GC collections</figcaption>
    <div class="chart-result compact"><strong>${reuse.collectionReduction}%</strong><span>fewer collections</span></div>
    ${bar("Original JS", reuse.original, "before")}
    ${bar("Hylo JS", reuse.hylo, "after")}
    <div class="chart-note">Median collections over eight executions per process, Node --jitless on ${reuse.environment.cpu}, Node ${reuse.environment.node}. Three processes per variant.</div>
    <div class="chart-note">The source constructs ${count(workload.originalConstructions)} point records per execution. The transformed loop reuses one record.</div>
    ${source(reuseEvidencePath, "Recorded GC results")}
  </figure>`;
}

export const benchmarksPage = {
  id: "benchmarks",
  nav: "Benchmarks",
  title: "Compiler benchmarks",
  intro: `In a scratch-reuse workload, Node with JIT disabled recorded ${reuse.collectionReduction}% fewer garbage collections after Hylo moved a temporary point outside the loop. These benchmarks show how to compare the same calculation before and after a selected pass.`,
  demo: "Inspect the scratch-reuse transformation",
  inLabel: "TypeScript source",
  outLabel: "Hylo-emitted JavaScript",
  prompt:
    "Each iteration computes a point’s squared magnitude. The helper reads the point’s fields without retaining it, so the pass can reuse one object for the next iteration.",
  cases: [
    {
      label: "Scratch reuse",
      input,
      output: variants.hylo.trimEnd(),
      result: `${count(workload.originalConstructions)} source constructions become one`,
      why: "The object is created before the loop. Each iteration updates x and y before calling magnitude2. The measured return value matched the original.",
      highlight: /const point|magnitude2\(point\)/,
      mark: /__hylo_h0/,
    },
  ],
  finding: "Read the results in context",
  facts: [
    `Scratch reuse: median total observed GC pause time fell from ${ms(reuse.originalPause)} ms to ${ms(reuse.hyloPause)} ms across eight executions. Median execution time per run fell from ${ms(reuse.originalTime)} ms to ${ms(reuse.hyloTime)} ms. Both variants used Node --jitless on ${reuse.environment.cpu} with Node ${reuse.environment.node}. The runner alternates three process pairs, warms each process twice and checks every result.`,
    `Vector arithmetic: scratch elision removed ${count(vector.objectConstructions)} source-level vector constructions per execution. Median time fell from ${ms(vector.original)} ms to ${ms(vector.hylo)} ms on ${vector.environment.cpu} with Node ${vector.environment.node}. The pooled median uses ${vector.samples} samples per variant across ${vector.processes} processes. Each sample averages ${vector.callsPerSample} executions after ${vector.warmup} warm-up calls. Compilation and startup are outside the interval. <a href="${repo}/blob/HEAD/${evidencePath}">Timing samples</a>.`,
    `For the vector workload with JIT disabled, median GC collections fell from ${count(vectorGc.originalCollections)} to ${count(vectorGc.hyloCollections)} over eight executions per process. Median total observed pause time fell from ${ms(vectorGc.originalPause)} ms to ${ms(vectorGc.hyloPause)} ms. Node’s PerformanceObserver counted events starting in the timed interval. <a href="${repo}/blob/HEAD/${gcEvidencePath}">GC samples</a>.`,
    "Source-level constructions count object expressions in the program. GC collections and pauses come from runtime observations. A JIT may eliminate allocations itself, so the source count does not measure heap allocations or predict frame time. Results can change with the workload and runtime.",
    "The ten synthetic kernels cover arrays, arithmetic, recursion, object creation and JSON. Their Node checker verifies complete result lines, including decimal digits, and ignores elapsed time. These checks establish reference results and do not measure Hylo speedup.",
  ],
  try: "Repeat the comparisons",
  requires:
    "Use Bun 1.3.14 and Node 26.9.0 from the checkout. The benchmark runners create temporary programs and print JSON to stdout. Run on an otherwise quiet machine and compare the recorded environment and checksums before interpreting times. The synthetic array kernels each allocate ten million entries.",
  cmd: "bun run bootstrap\nnode scripts/research/reuse-gc-benchmark.mjs\nnode scripts/research/vector-benchmark.mjs\nnode scripts/research/vector-gc-benchmark.mjs\nnode benchmarks/check-synthetic.ts",
  links: [
    ["benchmarks/workloads/hoist-reuse/README.md", "Scratch reuse methodology"],
    [reuseEvidencePath, "Scratch reuse GC records"],
    ["scripts/research/reuse-gc-benchmark.mjs", "Scratch reuse measurement runner"],
    ["benchmarks/workloads/simd-vec4f/README.md", "Vector arithmetic methodology"],
    [evidencePath, "Vector timing records"],
    [gcEvidencePath, "Vector GC records"],
    ["scripts/research/vector-benchmark.mjs", "Vector timing runner"],
    ["scripts/research/vector-gc-benchmark.mjs", "Vector GC runner"],
    ["benchmarks/README.md", "Synthetic inputs and Perry attribution"],
    ["benchmarks/check-synthetic.test.ts", "Reference checker failure tests"],
  ],
  investigation:
    "Try a representative hot loop from your application with the original and transformed builds. Check results on the same inputs, record the runtime and machine, and share timing distributions and GC observations alongside the emitted code.",
};
