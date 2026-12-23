// Replace the index page object in pages.mjs with this export.
// Render overviewCatalog after the lead and before demo(page) for the index page.
import { performance, gcPerformance, gcEvidencePath, evidencePath } from "./vector-evidence.mjs";
import { reusePerformance, reuseEvidencePath } from "./reuse-evidence.mjs";

const tools = [
  [
    "optimizer",
    "TypeScript optimizer",
    "Emit JavaScript with passes that remove temporary records, reuse scratch objects and simplify loops. Inspect applied and skipped decisions.",
  ],
  [
    "plugins",
    "Bundler plugins",
    "Run the JavaScript optimization pipeline during Vite, Rollup or Bun builds. Compare a bundled program with its original result and inspect source maps.",
  ],
  [
    "shaders",
    "Shader compiler",
    "Bake eligible three.js TSL fragments to SPIR-V and translate them with optional tools. Unsupported graphs and stages stay on the runtime path.",
  ],
  [
    "native",
    "Native compiler",
    "Build supported TypeScript functions through LLVM and the Zig runtime. Compare a deterministic integer result with Node. Known wrong results and crashes limit its use.",
  ],
  [
    "ubrowser",
    "μBrowser",
    "Supply a browser-style frame queue and input events to code running in a host you provide. The library leaves rendering and network transport to that host.",
  ],
  [
    "test262",
    "Test262 analysis",
    "Group external JavaScript test paths or recorded failures by feature and reason. The tool reads paths and reports without running tests or scoring conformance.",
  ],
  [
    "benchmarks",
    "Benchmarks",
    "Inspect measured vector and scratch-reuse workloads, or check ten synthetic kernels against fixed Node results. The synthetic checks establish reference results.",
  ],
];

export const overviewCatalog = `<section class="more" aria-labelledby="overview-tools">
  <h2 id="overview-tools">Choose a tool</h2>
  ${tools.map(([id, title, description]) => `<a href="${id}.html"><b>${title}</b><span>${description}</span><span aria-hidden="true">→</span></a>`).join("")}
</section>`;

export const overviewPage = {
  id: "index",
  nav: "Overview",
  title: "Hylo compiler and runtime tools",
  intro:
    "Hylo is an experimental TypeScript and JavaScript toolchain for graphics and application developers. Optimize JavaScript in a build, bake supported three.js shaders or explore native compilation. The toolkit also includes a browser-style host library and tools for checking language tests and benchmarks.",
  demo: "Run a small optimizer transformation",
  inLabel: "TypeScript source",
  outLabel: "Emitted JavaScript and decision",
  prompt:
    "The example enables the simplification pass. It can evaluate the constant multiplication before the program runs and records the decision. The core transform uses identity by default. The bundler plugins enable the JavaScript optimization pipeline.",
  cases: [
    {
      label: "Constant folding",
      input: "export const answer: number = 6 * 7;",
      output: "export const answer = 42;\nconstant-fold applied",
      result: "The emitted value is 42",
      why: "The type annotation is removed when TypeScript becomes JavaScript. Constant folding replaces the multiplication with its result.",
      highlight: /6 \* 7/,
      mark: /42|constant-fold/,
    },
  ],
  finding: "What the measurements show",
  facts: [
    `In the vector example, scratch elision removed ${performance.objectConstructions.toLocaleString("en-US")} source-level vector constructions per execution. The chart compares JavaScript variants on ${performance.environment.cpu} with Node ${performance.environment.node}; every timed execution returned the same result. Compilation and startup are outside the interval.`,
    `With Node's JIT disabled, the vector comparison recorded ${gcPerformance.collectionReduction}% fewer GC collections over eight executions per process. A separate scratch-reuse workload went from ${reusePerformance.original} to ${reusePerformance.hylo} collections, ${reusePerformance.collectionReduction}% fewer. These results describe the recorded workloads and environments.`,
    "Strict ES2025 support is incomplete. Validate transformed programs with your own inputs and retain the original execution path where the experimental compiler cannot safely handle a case. The native guide documents known wrong results and crashes.",
  ],
  try: "Try Hylo on a checkout",
  requires:
    "Use Bun 1.3.14 and Node 26.9.0. Bootstrap the checkout, then run the example above. It prints the emitted JavaScript followed by the pass decision.",
  cmd: "bun run bootstrap\nbun examples/optimizer/fold.ts",
  links: [
    ["examples/optimizer/fold.ts", "Constant-folding example"],
    ["packages/core/src/index.ts", "Core transform and passes"],
    ["benchmarks/workloads/simd-vec4f/README.md", "Vector workload and measurement method"],
    [evidencePath, "Vector timing samples"],
    [gcEvidencePath, "Vector GC measurements"],
    [reuseEvidencePath, "Scratch-reuse GC measurements"],
    ["native/README.md", "Native toolchain and known failures"],
    ["CONTRIBUTING.md", "Contribute a regression or fix"],
  ],
};
