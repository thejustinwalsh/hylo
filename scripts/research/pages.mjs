import { readFileSync } from "node:fs";
import {
  vectorExample,
  optimizationExamples,
  additionalOptimizationExamples,
  shaderExample,
} from "./optimizations.mjs";
import { evidencePath, performance, gcEvidencePath } from "./vector-evidence.mjs";
import { reuseEvidencePath } from "./reuse-evidence.mjs";
import { overviewPage } from "./overview-page.mjs";
import { benchmarksPage } from "./benchmarks-page.mjs";
import { nativeResearch, shaderResearch } from "./compiler-research.mjs";
import { optimizerIntro } from "./optimizer-guide.mjs";
import { pluginResearch } from "./plugin-research.mjs";
import { bundlerResearch } from "./bundler-research.mjs";
import { ubrowserResearch } from "./ubrowser-research.mjs";
import { test262Research } from "./test262-research.mjs";
const read = (path) => readFileSync(path, "utf8").trimEnd();
const job = (label, input, output, result, why, highlight, mark) => ({
  label,
  input,
  output,
  result,
  why,
  highlight,
  mark,
});
function featuredResearch(entries) {
  const first = entries[0];
  return {
    demo: first.title,
    demoId: first.id,
    inLabel: first.inLabel,
    outLabel: first.outLabel,
    prompt: first.description,
    cases: [job(first.title, first.input, first.output, first.impact, first.detail, /^$/, /^$/)],
    research: entries,
  };
}
export const pages = [
  overviewPage,
  {
    id: "optimizer",
    nav: "Optimizer",
    title: "TypeScript optimizer",
    intro: optimizerIntro,
    demo: "Scalar replacement of local objects",
    demoId: "scalar-replacement",
    inLabel: "TypeScript (loop body)",
    outLabel: "JavaScript (loop body)",
    prompt:
      "Vector math often uses short-lived records to express calculations. Hylo replaces all four records in this graphics workload with their individual fields, so the arithmetic operates directly on scalar values.",
    cases: [
      job(
        "Scalar replacement",
        vectorExample.input,
        vectorExample.output,
        `${performance.objectConstructions.toLocaleString("en-US")} vector constructions removed per run`,
        `The median execution time fell from ${performance.original.toFixed(2)} ms to ${performance.hylo.toFixed(2)} ms on ${performance.environment.cpu} with Node ${performance.environment.node}. The compiler preserves the arithmetic and f32 rounding, and every benchmark execution returned the same value.`,
        /const [abcd]/,
        /let __hylo_s/,
      ),
    ],
    catalog: [
      optimizationExamples.find((e) => e.id === "scratch-reuse"),
      ...optimizationExamples.filter((e) => e.id !== "scratch-reuse"),
      shaderExample,
    ],
    additional: additionalOptimizationExamples,
    finding: "Use the optimizer",
    facts: [
      "The Vite and Bun adapters run eight JavaScript optimization passes by default. Specify a subset or pass an empty array to disable them. Hylo records why each candidate applies or skips.",
      'The <a href="native.html">native compiler</a> develops additional optimizations including guarded specialization, SIMD lowering, arena allocation and parallel loops. The <a href="shaders.html">shader compiler</a> compiles eligible material graphs ahead of time.',
    ],
    try: "Reproduce the examples",
    requires:
      "Use Bun 1.3.14 and Node 26.9.0 from the checkout. This script regenerates the emitted code and compares the results with Node's execution of the original TypeScript.",
    cmd: "bun run bootstrap\nnode scripts/research/optimizations.mjs",
    links: [
      ["packages/core/src/index.ts", "Available passes and core API"],
      ["scripts/research/optimizations.mjs", "Inputs and output checks for every example"],
      ["benchmarks/workloads/simd-vec4f/README.md", "Vector arithmetic benchmark"],
      [evidencePath, "Vector benchmark measurements"],
      ["packages/core/src/passes/scratch-elision.ts", "Scalar replacement implementation"],
      [gcEvidencePath, "Interpreter-only GC measurements"],
      [reuseEvidencePath, "Scratch-reuse GC measurements"],
      ["scripts/research/reuse-gc-benchmark.mjs", "Measure scratch object reuse"],
      ["scripts/research/vector-gc-benchmark.mjs", "GC measurement runner"],
    ],
  },
  {
    id: "plugins",
    nav: "Optimizer plugins",
    title: "Vite, Rollup and Bun plugins",
    intro:
      "One optimizer works across Vite, Rollup and Bun. Each adapter lets you choose modules and passes, preserves source maps and records the reason for every transformation.",
    ...featuredResearch(pluginResearch),
    researchTitle: "Build integration features",
    finding: "Use the optimizer in a build",
    facts: [
      "The Vite and Rollup adapter runs at the module transformation stage and returns transformed JavaScript with a source map. Bun uses an onLoad hook. Both enable the same eight default JavaScript passes and accept an explicit pass list.",
      "Run the same application with and without the plugin. In the measured vector workload, Vite, Rollup and Bun each reported four scratch-elision sites and produced the same Node result. The source-level construction count, Node timing and interpreter GC events are recorded separately.",
      "Application modules are eligible by default. JSX and TSX, excluded modules, declarations and assets remain with the host loaders. Dependencies require opt-in.",
    ],
    try: "Install the experimental release",
    requires:
      'Install the package from the GitHub Release tarball in your project, then add the plugin shown under <a href="#build-adapters">Use the same optimizer in three bundlers</a>. The <a href="https://github.com/thejustinwalsh/hylo/blob/HEAD/docs/optimizer-package.md">package guide</a> also covers programmatic use. From a Hylo checkout, the evidence script reproduces the build and timing comparisons.',
    cmd: "npm install -D https://github.com/thejustinwalsh/hylo/releases/download/optimizer-v0.1.0-experimental.0/hylo-optimizer-0.1.0-experimental.0.tgz",
    links: [
      ["docs/optimizer-package.md", "Installed package API and adapters"],
      [
        "benchmarks/workloads/plugin-research/README.md",
        "Comparison methodology and reproducible command",
      ],
      [
        "benchmarks/workloads/plugin-research/reference.json",
        "Recorded bundles, source maps, timings and GC",
      ],
      ["scripts/research/plugin-evidence.ts", "Build and measurement runner"],
      ["examples/plugins/optimize-vectors.ts", "Focused Bun build and Node parity check"],
      ["examples/three/verify.ts", "Vite and Bun particle comparison"],
      ["packages/plugin-vite/src/index.ts", "Vite and Rollup adapter"],
      ["packages/plugin-bun/src/index.ts", "Bun adapter"],
    ],
  },
  {
    id: "shaders",
    nav: "Shaders",
    category: "three.js shader compiler",
    title: "Shader compiler",
    intro:
      "Hylo compiles eligible three.js TSL materials to SPIR-V before the game runs. Shared nodes compute once per shader, and the runtime looks up the right binary by its graph key.",
    demo: shaderResearch[0].title,
    demoId: shaderResearch[0].id,
    inLabel: shaderResearch[0].inLabel,
    outLabel: shaderResearch[0].outLabel,
    prompt: shaderResearch[0].description,
    cases: [
      job(
        "Shared expression",
        shaderResearch[0].input,
        shaderResearch[0].output,
        shaderResearch[0].impact,
        shaderResearch[0].detail,
        /wave/,
        /sin|_16/,
      ),
    ],
    research: shaderResearch,
    finding: "Compile once, bind across targets",
    facts: [
      "The compiler captures real TSL graph nodes, lowers the eligible fragment graphs to MLIR SPIR-V and serializes the result. The runtime resolver uses the graph key and stage or the generated source hash to find a verified artifact.",
      "Vulkan receives SPIR-V directly. With SPIRV-Cross installed the fan-out can also produce GLSL, ESSL, HLSL and MSL. DXIL requires DXC and additional signing constraints. Missing targets are omitted from the manifest.",
      "The verified examples above measure emitted operations, binary size and adapter calls. Driver optimization and actual rendering performance are separate experiments. The native adapter still builds generated three.js source for pipeline layout.",
    ],
    try: "Bake and inspect the gradient",
    requires:
      "Use macOS, Bun 1.3.14, Xcode Command Line Tools, LLVM 22 with MLIR and Zig 0.15.x. The shader guide includes optional validation and translation tools. Baking executes the supplied builder module, so use trusted inputs.",
    cmd: "bun run bootstrap\nbun run example:shader",
    links: [
      ["scripts/research/shader-evidence.ts", "Reproduce the shader optimization experiments"],
      [
        "benchmarks/workloads/shader-research/reference.json",
        "Emitted code, binary sizes and adapter measurements",
      ],
      ["native/shader/README.md", "Shader toolchain and known limits"],
      ["native/shader/emit/compose.ts", "Shared expressions and input reuse"],
      ["native/shader/emit/materialize.ts", "Shader function expansion"],
      ["native/shader/runtime/intercept.ts", "Precompiled module binding"],
      ["native/shader/runtime/manifest.ts", "Content-addressed artifact files"],
      ["native/shader/coverage/coverage.json", "Operation coverage"],
      ["scripts/optional-tools.md", "Optional validator and translators"],
    ],
  },
  {
    id: "native",
    nav: "Native compiler",
    category: "TypeScript to native code",
    title: "Native compiler",
    intro:
      "Hylo compiles TypeScript to native executables with LLVM. It packs numeric fields into streams, reuses frame memory and splits independent work across threads. A Zig runtime handles dynamic values.",
    demo: nativeResearch[0].title,
    demoId: nativeResearch[0].id,
    inLabel: nativeResearch[0].inLabel,
    outLabel: nativeResearch[0].outLabel,
    prompt: nativeResearch[0].description,
    cases: [
      job(
        "Integer RNG",
        nativeResearch[0].input,
        nativeResearch[0].output,
        nativeResearch[0].impact,
        nativeResearch[0].detail,
        /BigInt|MASK64|rotl64/,
        /i64|fshl/,
      ),
    ],
    research: nativeResearch,
    finding: "Native lowering",
    facts: [
      'The RNG case uses David Blackman and Sebastiano Vigna’s <a href="https://prng.di.unimi.it/xoshiro256plusplus.c">xoshiro256++ algorithm</a> through Hylo’s explicit native intrinsic.',
      "Strict ECMAScript support is experimental. The <a href='https://github.com/thejustinwalsh/hylo/blob/HEAD/native/README.md#known-wrong-results-and-crashes'>native guide</a> documents a string conversion mismatch and a nullish-selection crash.",
      "The frontend uses proofs of closed-world value flow and object lifetimes to specialize representations. The LLVM backend emits numeric operations, vector instructions and native function calls. The Zig runtime owns dynamic semantics, allocation and the worker pool.",
      "The focused timing comparisons use the same TypeScript sources in Node and Hylo, with matching integer checksums. The LLVM excerpts come from the real compiler’s diagnostic-enabled IR, with debug annotations and intervening lines omitted. Timing binaries disable diagnostic counters.",
      "The CLI writes executable IR and links a native program. Run mode evaluates the original source in Node and checks the executable’s signed safe-integer result. Export a synchronous zero-argument function named main, or give an entry name.",
    ],
    try: "Compile and run the arena workload",
    requires:
      "Use a C toolchain, Rust with Cargo, LLVM 22 and Zig 0.15.x. The wrapper locates Homebrew tools or accepts HYLO_LLVM_PREFIX and HYLO_ZIG_PREFIX. Bootstrap with Bun 1.3.14 and Node 26.9.0. Run trusted input in an isolated environment.",
    cmd: "bun run bootstrap\nbun run native-run --entry benchmarks/workloads/native-research/arena.ts --entry-name runArenaChurnChecksum",
    links: [
      ["scripts/research/native-evidence.ts", "Reproduce the numeric and allocation experiments"],
      [
        "benchmarks/workloads/native-research/reference.json",
        "Timing samples, checksums and LLVM excerpts",
      ],
      ["packages/cli/README.md", "CLI options and scope"],
      ["native/README.md", "Native toolchain and known failures"],
      ["packages/core/src/p2-executable.ts", "Frontend lowering and specialization"],
      ["native/compiler/src/inkwell_backend.rs", "LLVM emission and native linking"],
      ["native/runtime/src/hylo_arena.zig", "Arena allocator"],
      ["native/runtime/src/hylo_parallel.zig", "Parallel worker pool"],
    ],
  },
  {
    id: "bundler",
    nav: "Bundler",
    category: "Native app builds",
    title: "Native app bundler",
    intro:
      "Hylo builds native apps around your WebGPU game and its HTML and CSS interface. Vite updates the native window as you edit. Hylo prepares recorded pipelines during loading.",
    ...featuredResearch(bundlerResearch),
    researchTitle: "Bundler features",
    finding: "What an app can use",
    facts: [
      "Bun runs desktop games. Static Hermes compiles iOS games ahead of time. Android supports both Hermes bytecode and ahead-of-time builds. μBrowser supplies browser APIs, wgpu connects WebGPU to the platform, and Blitz paints HTML and CSS above the game.",
      "Use one WebGPU device and one presenting canvas per window. For extra views, render into textures and composite them on the same canvas. WebGL games need a WebGPU renderer.",
      "The bundled three.js prepares hidden objects after a render. Record scenes that change materials later so the app can prepare those pipelines too.",
    ],
    try: "Build Match-3D on macOS",
    requires:
      "Start on an Apple silicon Mac with Bun 1.3.14, Node 26.9.0, Xcode Command Line Tools, CMake, Rust and Chrome. The experimental bundler builds from source. Compile the native libraries once, then build and open the game.",
    cmd: "git clone --branch release https://github.com/thejustinwalsh/hylo.git\ncd hylo\nbun run bootstrap\nbash packages/bundler/native/build.sh\nnpm --prefix examples/match-3d ci\nbun run hylo build examples/match-3d\nopen examples/match-3d/dist-native/match-3d.app",
    links: [
      ["packages/bundler/AGENTS.md", "Commands, recordings, loading screens and limits"],
      ["examples/match-3d/README.md", "The example game and its license"],
      ["packages/bundler/verify.ts", "Build, move and play check"],
      ["packages/bundler/verify-dev.ts", "Hot update check"],
      ["packages/bundler/verify-scenes.ts", "Hidden object check"],
      ["packages/host/blitz-dom/README.md", "Native host"],
    ],
  },
  {
    id: "ubrowser",
    nav: "μBrowser",
    category: "Portable TypeScript library",
    title: "μBrowser host library",
    intro:
      "A native window can run unmodified three.js controls. The host supplies its canvas, clock and input. μBrowser delivers the events and animation callbacks the game expects.",
    ...featuredResearch(ubrowserResearch),
    researchTitle: "Host runtime features",
    finding: "Integrate a host",
    facts: [
      "Pass a Platform to install() with raf, window, document, navigator, canvas, images and net. An optional third argument supplies an isolated globals object. Otherwise the library installs its browser-style interfaces on globalThis.",
      "The headless three.js example provides ownerDocument and getRootNode on its canvas. The core handles pointer synthesis, event routing and animation scheduling. Hosts own rendering, native input acquisition, image decoding and network transports.",
      "This surface is designed for application hosting. Listener options are currently ignored and the location stub cannot navigate. The core retains its BSD 3-Clause license.",
    ],
    try: "Run the three.js host experiment",
    requires:
      "Use Node 26.9.0 in a Hylo checkout. Bootstrap the locked three.js dependency, then run the headless host experiments. The script checks actual OrbitControls coordinates and prints the input and frame traces.",
    cmd: "bun run bootstrap\nnode examples/ubrowser/research/measure.ts",
    links: [
      ["examples/ubrowser/research/README.md", "Experiment method and host requirements"],
      ["examples/ubrowser/research/measure.ts", "Actual three.js control and frame examples"],
      ["examples/ubrowser/research/reference.json", "Recorded camera coordinates and event traces"],
      ["packages/ubrowser/README.md", "Host library API"],
      ["packages/ubrowser/core.ts", "Platform, install, input and frame queue"],
      ["packages/ubrowser/test/pointer-properties.test.ts", "Generated pointer sequence tests"],
      ["packages/ubrowser/LICENSE", "BSD 3-Clause license"],
    ],
  },
  {
    id: "test262",
    nav: "Test262",
    title: "Test262 analysis",
    intro:
      "Hundreds of language tests can fail on one missing operation. Hylo groups failures by feature and traces them back to the compiler or runtime behavior they share.",
    ...featuredResearch(test262Research),
    researchTitle: "Inventory and report analysis features",
    finding: "Interpret the inventory and run reports",
    facts: [
      "Test262 path classification is based on naming rules. Candidate counts include tests for drafts, policy boundaries and different configurations. Run admission, executed rows and passing results require the separate execution harness.",
      "Reports carry a full upstream revision and a rows array. Each row includes a file, verdict and reason. Hylo recomputes outcome totals, retains separate verdicts and rejects duplicate observations or mismatched revisions. Correctness and representation-boundary failures are prioritized ahead of ordinary unsupported features.",
      "Use the original observed diagnostics and test inputs to confirm a shared implementation area before modifying the compiler. The synthetic report examples exercise the analysis tool itself.",
    ],
    try: "Analyze the sample reports",
    requires:
      "Use Node 26.9.0 from a Hylo checkout. The synthetic report experiment requires no upstream suite. To reproduce the complete candidate inventory, see the pinned upstream Test262 revision and separate command in the experiment README.",
    cmd: "node examples/test262/research/reports.mjs",
    links: [
      ["examples/test262/research/README.md", "Pinned inventory and sample report methods"],
      ["examples/test262/research/inventory.json", "Complete upstream inventory counts"],
      ["examples/test262/research/reports.json", "Actual synthetic report outputs"],
      ["packages/test262/README.md", "Inventory and report input formats"],
      ["packages/test262/src/index.ts", "Validation and summary API"],
      ["packages/test262/src/classifier.ts", "Path and diagnostic classification rules"],
      ["packages/test262/test/classifier.test.ts", "Tests for classification and priority"],
    ],
  },
  benchmarksPage,
];
