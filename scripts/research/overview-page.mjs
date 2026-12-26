import { readFileSync } from "node:fs";
import { performance, gcPerformance, gcEvidencePath, evidencePath } from "./vector-evidence.mjs";
import { reusePerformance, reuseEvidencePath } from "./reuse-evidence.mjs";
import { vectorExample } from "./optimizations.mjs";
import { pluginResearch } from "./plugin-research.mjs";
import { bundlerImpact } from "./bundler-research.mjs";
import { ubrowserResearch } from "./ubrowser-research.mjs";
import { test262Research } from "./test262-research.mjs";
import { nativeResearch, shaderResearch } from "./compiler-research.mjs";

const nativeStream = nativeResearch.find((row) => row.id === "stream");
const nativeArena = nativeResearch.find((row) => row.id === "arena");
const sharedShader = shaderResearch.find((row) => row.id === "shared");
const shader = JSON.parse(
  readFileSync("benchmarks/workloads/shader-research/reference.json", "utf8"),
);
const shared = shader.shaderCases.shared;
const separate = shader.shaderCases.separate;
const fewer = Math.round(
  (1 - (shared.ops.FMul + shared.ops["GL.Sin"]) / (separate.ops.FMul + separate.ops["GL.Sin"])) *
    100,
);
const count = (n) => n.toLocaleString("en-US");

const tools = [
  [
    "optimizer",
    "TypeScript optimizer",
    "Remove temporary objects, reuse scratch storage and simplify computations in TypeScript and JavaScript.",
    `${count(performance.objectConstructions)} temporary vector constructions removed per execution; ${performance.reduction}% less median Node execution time in the vector workload.`,
  ],
  [
    "plugins",
    "Bundler plugins",
    "Apply the optimizer during Vite, Rollup and Bun builds without changing application code.",
    `${pluginResearch[0].impact} in Vite, Rollup and Bun. All builds match Node.`,
  ],
  [
    "native",
    "Native compiler",
    "Compile TypeScript to native executables using LLVM and a Zig runtime, including arena allocation, SIMD and automatic parallel dispatch.",
    `Numeric record streams measured ${nativeStream.impact}. Frame-local arrays measured ${nativeArena.impact}.`,
  ],
  [
    "shaders",
    "Shader compiler",
    "Compile eligible three.js TSL material graphs to GPU shader binaries before rendering.",
    `${sharedShader.impact}. Reuse precompiled shader artifacts through the runtime adapter.`,
  ],
  [
    "bundler",
    "App bundler",
    "Build a WebGPU game made with Vite or Bun into a desktop or phone app without changing the game's source.",
    `${bundlerImpact} in the Match-3D example.`,
  ],
  [
    "ubrowser",
    "μBrowser",
    "Run browser-oriented graphics code inside an application host that supplies canvas, input, animation frames and platform services.",
    ubrowserResearch[0].impact + " with unmodified three.js controls.",
  ],
  [
    "test262",
    "Test262 analysis",
    "Turn language test paths and recorded results into an inventory and a feature-level failure analysis.",
    test262Research[0].impact + " in a pinned upstream checkout.",
  ],
  [
    "benchmarks",
    "Compiler benchmarks",
    "Measure the same workloads across compiler outputs and compare checksums, garbage collection, emitted operations and runtime timing.",
    `${reusePerformance.collectionReduction}% fewer GC collections in the scratch-reuse experiment; source and raw observations are included.`,
  ],
];

export const overviewCatalog = `<section class="more" aria-labelledby="overview-tools">
  <h2 id="overview-tools">Explore the tools</h2>
  ${tools.map(([id, title, description, result]) => `<a href="${id}.html"><b>${title}</b><span>${description}<span class="product-finding">${result}</span></span><span aria-hidden="true">→</span></a>`).join("")}
</section>`;

export function overviewHero() {
  return `<figure class="vector-comparison overview-results"><figcaption class="chart-heading">Selected research results</figcaption>
    <a class="overview-result" href="optimizer.html#scalar-replacement">
      <strong>${count(performance.objectConstructions)}</strong>
      <span>temporary vector constructions removed in one execution of the JavaScript workload</span>
    </a>
    <a class="overview-result" href="native.html#stream">
      <strong>${nativeStream.impact.split(" · ")[0]}</strong>
      <span>native execution of the numeric record stream compared with Node</span>
    </a>
    <a class="overview-result" href="shaders.html#shared">
      <strong>${fewer}% fewer</strong>
      <span>multiply and sine operations in the emitted shared-expression fragment shader</span>
    </a>
    <p class="chart-note">Each result links to the matching source, compiler output and recorded measurements.</p>
  </figure>`;
}

export const overviewPage = {
  id: "index",
  nav: "Overview",
  title: "TypeScript compiler and runtime toolkit",
  intro:
    "Hylo is an experimental toolchain for TypeScript and JavaScript graphics applications on the web and in native hosts. It optimizes JavaScript during builds, compiles TypeScript to native executables, bakes three.js materials into GPU shaders and builds web games into macOS apps. The runtime library helps host browser-oriented applications, and the research tools measure correctness and performance.",
  demo: "Optimize vector arithmetic",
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
  finding: "Research results",
  facts: [
    `The vector workload compares identity emission with scratch elision on ${performance.environment.cpu}, Node ${performance.environment.node}. With JIT disabled, the same workload recorded ${gcPerformance.collectionReduction}% fewer GC collections. The scratch-reuse experiment recorded ${reusePerformance.collectionReduction}% fewer collections. <a href="benchmarks.html">Explore the measurements and reproduction commands.</a>`,
    "The native compiler aims for broad strict ECMAScript semantics with sound static lowering, guarded specialization and a Zig dynamic runtime. Support remains experimental. The native guide records known failures, and the shader and host pages identify their current integration frontiers.",
  ],
  try: "Run the optimized vector bundle",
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
    ["CONTRIBUTING.md", "Contribute a regression or experiment"],
  ],
};
