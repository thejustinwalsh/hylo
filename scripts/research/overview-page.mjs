import { readFileSync } from "node:fs";
import { performance, gcPerformance, gcEvidencePath, evidencePath } from "./vector-evidence.mjs";
import { reusePerformance, reuseEvidencePath } from "./reuse-evidence.mjs";
import { vectorExample } from "./optimizations.mjs";
import { streamTiming } from "./compiler-research.mjs";

const shader = JSON.parse(
  readFileSync("benchmarks/workloads/shader-research/reference.json", "utf8"),
);
const shared = shader.shaderCases.shared;
const separate = shader.shaderCases.separate;
const operations = (graph) => graph.ops.FMul + graph.ops["GL.Sin"];
const count = (n) => n.toLocaleString("en-US");

const targets = [
  ["macOS", "apple", "desktop"],
  ["Windows", "windows", "desktop"],
  ["Linux", "linux", "desktop"],
  ["Steam", "steam", "steam"],
  ["iOS", "apple", "phones"],
  ["Android", "android", "phones"],
];

const findings = [
  {
    title: "JavaScript optimizer",
    link: "optimizer.html#scalar-replacement",
    result: `${performance.reduction}% less time`,
    text: "The optimizer replaced over a million temporary vectors with local variables. Node returned the exact same number.",
    before: performance.original,
    after: performance.hylo,
    labels: ["Original", "Hylo JS"],
    format: (value) => `${value.toFixed(2)} ms`,
  },
  {
    title: "Native compiler",
    link: "native.html#stream",
    result: `${streamTiming.speedup.toFixed(1)}× faster`,
    text: "LLVM updated four simulation cells at once after Hylo grouped each field into its own array. The checksum matched Node’s.",
    before: streamTiming.node,
    after: streamTiming.compiled,
    labels: ["Node", "Native"],
    format: (value) => `${value.toFixed(3)} ms`,
  },
  {
    title: "Shader compiler",
    link: "shaders.html#shared",
    result: `${operations(separate)} → ${operations(shared)} operations`,
    text: "Three color channels share a single wave. The fragment shader emits one multiply and one sine call for all three.",
    before: separate.bytes,
    after: shared.bytes,
    labels: ["Separate", "Shared"],
    format: (value) => `${value} B`,
  },
];

function findingCard({ title, link, result, text, before, after, labels, format }) {
  const row = (label, value) =>
    `<span class="sample">${label}<span aria-hidden="true"><i style="width:${((value / before) * 100).toFixed(2)}%"></i></span><b>${format(value)}</b></span>`;
  return `<a class="finding" href="${link}">
    <span class="kicker">${title}<span aria-hidden="true">→</span></span>
    <strong>${result}</strong><p>${text}</p>
    <div>${row(labels[0], before)}${row(labels[1], after)}</div>
  </a>`;
}

const tools = [
  ["bundler", "App bundler", "Native builds, pipeline recording and browser compatibility checks."],
  [
    "optimizer",
    "TypeScript optimizer",
    "Eight passes transform typed source into leaner JavaScript.",
  ],
  [
    "plugins",
    "Build plugins",
    "Vite, Rollup and Bun adapters with source maps and per-module decisions.",
  ],
  ["ubrowser", "μBrowser", "Browser events and animation frames for native three.js hosts."],
  ["native", "Native compiler", "TypeScript loops lower to vector instructions in LLVM."],
  ["shaders", "Shader compiler", "Ahead-of-time SPIR-V compilation for three.js materials."],
  ["test262", "Test262 analysis", "ECMAScript test failures grouped by their shared diagnostics."],
  [
    "benchmarks",
    "Benchmarks",
    "Reproducible timings, output checks and garbage collection traces.",
  ],
];

export const overviewCatalog = `<div class="targets">
  <span class="kicker">Build targets</span>
  ${targets.map(([name, icon, anchor]) => `<a href="bundler.html#${anchor}"><img alt="" src="assets/${icon}.svg" width="21" height="21">${name}</a>`).join("")}
  <a href="bundler.html#targets">Compatibility →</a>
</div>
<section class="highlights" aria-labelledby="research">
  <div class="section-heading"><h2 id="research">Research highlights</h2><a href="benchmarks.html">All benchmarks →</a></div>
  <div class="findings">${findings.map(findingCard).join("")}</div>
  <p class="method">Median timings on ${performance.environment.cpu} for two different workloads. Shader figures measure emitted SPIR-V. <a href="https://github.com/thejustinwalsh/hylo/tree/faba6f98bfa952e5216885116435de49d9a45399/benchmarks/workloads">Justin Walsh’s Hylo experiments · faba6f98 ↗</a></p>
</section>
<section class="case-study">
  <div><span class="kicker">App bundler</span><h2>Zero pipeline builds during Match-3D play</h2>
  <p>When a new material appears, compiling its pipeline can stall the game. Hylo records the pipelines a scene uses and prepares them during loading.</p>
  <p>The macOS verifier built the game from unchanged source, moved the app to a different folder and played it there. The recorded Metal pipelines covered every move.</p>
  <a href="bundler.html#shader-stalls">Recording script and results →</a></div>
  <a href="bundler.html#recording"><img src="match-3d.jpg" width="1600" height="582" loading="lazy" alt="Match-3D in Chrome and the native app, side by side"><span>Match-3D in Chrome and Hylo · Video →</span></a>
</section>
<section class="more" aria-labelledby="overview-tools">
  <h2 id="overview-tools">The Hylo toolkit</h2>
  <div>${tools.map(([id, title, description]) => `<a href="${id}.html"><b>${title}</b><span>${description}</span><span aria-hidden="true">→</span></a>`).join("")}</div>
</section>`;

export const overviewPage = {
  id: "index",
  nav: "Overview",
  title: "Native builds for WebGPU games.",
  intro:
    "Hylo packages your Vite or Bun game for desktop and mobile without shipping a browser. Its optimizer turns TypeScript into leaner JavaScript at build time.",
  demo: "Vector arithmetic before and after compilation",
  inLabel: "TypeScript (loop body)",
  outLabel: "Hylo-emitted JavaScript",
  prompt:
    "Vector objects are common in graphics and physics code. The optimizer replaces four temporary objects per loop iteration with their fields, preserving the explicitly rounded calculations.",
  cases: [
    {
      label: "Scalar replacement",
      input: vectorExample.input,
      output: vectorExample.output,
      result: `${count(performance.objectConstructions)} temporary constructions removed per execution`,
      why: `Across the checked vector workload, median execution time fell from ${performance.original.toFixed(2)} ms to ${performance.hylo.toFixed(2)} ms in Node. The emitted code and input produce the same floating-point result.`,
      highlight: /const [abcd]/,
      mark: /let __hylo_s/,
    },
  ],
  finding: "Inside the optimized loop",
  facts: [
    `The vector workload compares the original JavaScript with Hylo’s optimized output on ${performance.environment.cpu}, Node ${performance.environment.node}. With the JIT disabled, Node recorded ${gcPerformance.collectionReduction}% fewer garbage collections here and ${reusePerformance.collectionReduction}% fewer in the scratch-reuse experiment. <a href="benchmarks.html">Benchmark methods and data</a>`,
    "The same optimizer runs in Vite, Rollup and Bun. Each adapter reports which changes it made and why. Source maps connect the generated JavaScript to the original module.",
  ],
  try: "Vector benchmark quickstart",
  requires:
    "Use Bun 1.3.14 and Node 26.9.0 from a Hylo checkout. This example builds the same vector module with and without the plugin and compares the results in Node.",
  cmd: "bun run bootstrap\nbun examples/plugins/optimize-vectors.ts",
  links: [
    ["examples/plugins/optimize-vectors.ts", "Vector bundler example"],
    ["packages/core/src/index.ts", "Core transform and passes"],
    [evidencePath, "Vector timing samples"],
    [gcEvidencePath, "Vector GC measurements"],
    [reuseEvidencePath, "Scratch-reuse GC measurements"],
    ["docs/architecture.md", "Compiler and runtime architecture"],
    ["CONTRIBUTING.md", "Contributor guide"],
  ],
};
