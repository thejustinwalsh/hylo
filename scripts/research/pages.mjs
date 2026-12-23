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
import { summarizeTest262Inventory } from "../../packages/test262/src/index.ts";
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
    investigation:
      "Try the passes on a representative hot loop in your project. Share the original and emitted JavaScript, exact output comparison, and per-frame timing distribution. If the pass skips a safe transformation, include its decision record and a minimal regression.",
  },
  {
    id: "plugins",
    nav: "Bundler plugins",
    title: "Bundler plugins",
    intro:
      "Hylo transforms JavaScript and TypeScript modules during Vite, Rollup and Bun builds. Add the plugin to your build to run the default optimization passes before the bundler emits its output. Use decision callbacks to inspect what changed.",
    demo: "Configure a build",
    inLabel: "Plugin setup",
    outLabel: "Example result",
    prompt:
      "For a module containing <code>function add(value: number) { return value + (6 * 7); }</code>, the constant-fold pass can emit <code>return value + 42</code>. The examples below show how to enable the plugin and how to select a smaller pass set.",
    cases: [
      job(
        "Vite",
        `// vite.config.ts
import { defineConfig } from "vite";
import { hylo } from "hylo-optimizer/vite";

export default defineConfig({
  plugins: [hylo()],
});`,
        `// Emitted JavaScript excerpt
function add(value) {
  return value + 42;
}`,
        "The plugin transforms eligible modules before Vite bundles them.",
        "Vite and Rollup use the same adapter. It returns transformed JavaScript and a source map for supported modules. JSX and TSX remain with the host loader.",
        /hylo\(\)/,
        /42/,
      ),
      job(
        "Bun",
        `import { hyloBun } from "hylo-optimizer/bun";

const result = await Bun.build({
  entrypoints: ["./src/main.ts"],
  target: "browser",
  plugins: [hyloBun()],
});
if (!result.success) {
  throw new AggregateError(result.logs, "Build failed");
}`,
        `// Emitted JavaScript excerpt
function add(value) {
  return value + 42;
}`,
        "Bun loads transformed modules through its onLoad hook.",
        "The Bun adapter uses the same selected passes and leaves excluded files, JSX and TSX to Bun or another loader.",
        /hyloBun\(\)/,
        /42/,
      ),
      job(
        "Choose passes",
        `// vite.config.ts
import { defineConfig } from "vite";
import { hylo } from "hylo-optimizer/vite";
import { simplifyPass } from "hylo-optimizer";

export default defineConfig({
  plugins: [hylo({
    passes: [simplifyPass],
    onDecisions: (file, rows) => {
      for (const row of rows)
        console.log(file, row.optimization, row.status);
    },
  })],
});`,
        `// Decision for the example expression
constant-fold applied`,
        "An explicit passes array replaces the default set.",
        "Use onDecisions to inspect applied and skipped candidates. An empty passes array disables optimization while retaining the transform pipeline. Scope modules with the config include and exclude options.",
        /simplifyPass/,
        /applied/,
      ),
    ],
    finding: "What the build checks",
    facts: [
      "The vector example recorded four scratch-elision applications. Node returned 459736.60932793096 for both the original source and optimized Bun bundle.",
      "The particle example built with Vite and Bun, with and without Hylo. All four bundles matched the Node reference for 20,000 particles over 140 steps. The optimized builds recorded scratch elision for dx, dy and dz.",
      "The plugin tests cover source mapping, module selection and decision callbacks. Validate behavior and performance on your own application before shipping.",
    ],
    try: "Install the experimental release",
    requires:
      "Install from the GitHub Release tarball. For a source checkout, run bun run bootstrap, then bun examples/plugins/optimize-vectors.ts to compare the original and optimized bundle in Node.",
    cmd: "npm install -D https://github.com/thejustinwalsh/hylo/releases/download/optimizer-v0.1.0-experimental.0/hylo-optimizer-0.1.0-experimental.0.tgz",
    links: [
      ["examples/plugins/optimize-vectors.ts", "Bun build and Node parity check"],
      ["examples/three/verify.ts", "Vite and Bun particle comparison"],
      ["packages/plugin-vite/src/index.ts", "Vite and Rollup adapter"],
      ["packages/plugin-bun/src/index.ts", "Bun adapter"],
      ["packages/plugin-vite/test/adapter.test.ts", "Source map and module selection tests"],
    ],
  },
  {
    id: "shaders",
    nav: "Shaders",
    category: "three.js shader compiler",
    title: "Shader compiler",
    intro:
      "Hylo compiles three.js TSL material graphs into GPU shader binaries ahead of time. It reuses shared computations within a shader and resolves precompiled artifacts by graph key, moving eligible shader compilation out of program creation.",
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
    investigation:
      "Extend the fragment bake gate to cover UniformGroupNode, TextureNode and selection nodes in the checked examples. Vertex and compute support and derivative lowering are further frontiers. Compare precompiled and runtime material pixels on a real GPU, then measure shader build and pipeline creation latency.",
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
      "Hylo compiles TypeScript and JavaScript to native executables using LLVM and a Zig runtime. The research targets numeric and interactive workloads with static lowering, arena allocation, vector operations and automatic parallelization. When values are dynamic, guarded specialization retains a generic execution path.",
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
      "The frontend uses proofs of closed-world value flow and object lifetimes to specialize representations. The LLVM backend emits numeric operations, vector instructions and native function calls. The Zig runtime owns dynamic semantics, allocation and the worker pool.",
      "The focused timing comparisons use the same TypeScript sources in Node and Hylo, with matching integer checksums. The LLVM excerpts come from the real compiler’s diagnostic-enabled IR, with debug annotations and intervening lines omitted. Timing binaries disable diagnostic counters.",
      "The CLI writes executable IR and links a native program. Run mode evaluates the original source in Node and checks the executable’s signed safe-integer result. Export a synchronous zero-argument function named main, or give an entry name.",
    ],
    investigation:
      "Strict ES2025 support remains experimental. The native guide includes a captured-string conversion mismatch and a nullish-selection crash. Develop small reproductions with Node oracles. The next performance experiments should measure frame-latency distributions, SIMD speed and worker dispatch crossover on larger independent workloads.",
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
    id: "ubrowser",
    nav: "μBrowser",
    category: "Portable TypeScript library",
    title: "μBrowser host runtime",
    intro:
      "μBrowser supplies animation scheduling and input dispatch for browser-oriented 3D code running in another host. The host provides a canvas, window, document and platform services, then calls update once per frame.",
    demo: "Dispatch a pointer move before rendering",
    inLabel: "Headless host example",
    outLabel: "Node event trace",
    prompt:
      "The headless example installs a host into an isolated globals object. The first update establishes the pointer position. After the pointer moves, the next update dispatches the event, runs the queued frame callback and presents the canvas.",
    cases: [
      job(
        "Host update",
        "const input = " +
          read("examples/ubrowser/node.ts")
            .split("const input = ")[1]
            .split("assert.deepEqual(trace,")[0]
            .trimEnd(),
        "present → pointermove → frame 16 → present",
        "The first update presents once. The next update dispatches pointermove before the callback receives timestamp 16, then presents again.",
        "The example checks this exact order with a Node assertion. The host supplies the clock and the canvas presentation method.",
        /session\.update|requestAnimationFrame/,
        /pointermove/,
      ),
    ],
    finding: "Host contract and limits",
    facts: [
      "Pass a Platform to install() with raf, window, document, navigator, canvas, images and net. Pass an empty globals object as the third argument to keep installation isolated. Omitting it writes to globalThis.",
      "makeRaf() snapshots queued callback IDs on each drain. Callbacks scheduled during a drain wait for the next frame, while a callback can still cancel another pending callback in the current frame.",
      "pointerFromState() turns position and button changes into pointer events. Hosts can also supply event feeds directly. Listener options are ignored and the location stub cannot navigate.",
      "The library does not supply a renderer, image decoder or network transport. The host must implement the services its application uses. The headless example deliberately rejects image and network calls.",
    ],
    try: "Run the headless host",
    requires:
      "Use Node 26.9.0 from the Hylo checkout. The headless example imports the local TypeScript core and needs no runtime dependencies.",
    cmd: "node examples/ubrowser/node.ts",
    links: [
      ["packages/ubrowser/core.ts", "Platform, install and frame queue"],
      ["examples/ubrowser/node.ts", "Complete headless host"],
      ["packages/ubrowser/test/core.test.ts", "Frame and input behavior tests"],
      ["packages/ubrowser/test/pointer-properties.test.ts", "Generated pointer sequence tests"],
      ["packages/ubrowser/LICENSE", "BSD 3-Clause license"],
    ],
  },
  {
    id: "test262",
    nav: "Test262",
    title: "Test262 inventory and report analysis",
    intro:
      "Group Test262 file paths to see which JavaScript features a test inventory contains, or combine existing run reports to investigate failures. The tool reads names and JSON. It never executes the tests or establishes a conformance score.",
    demo: "Count candidate tests without counting helpers",
    inLabel: "Synthetic paths on standard input",
    outLabel: "Inventory JSON",
    prompt:
      "A file list may contain duplicate paths and helper files. Compare the same list with a helper renamed as a test. The Array count changes while the Number group stays the same.",
    cases: (() => {
      const base = [
        "test/built-ins/Array/map.js",
        "test/built-ins/Array/map.js",
        "test/built-ins/Array/data_FIXTURE.js",
        "test/built-ins/Number/isFinite.js",
      ];
      const example = (paths, label, why) => ({
        label,
        input: paths.join("\n"),
        output: JSON.stringify(summarizeTest262Inventory(paths), null, 2),
        result:
          label === "Helper renamed" ? "3 unique candidate paths" : "2 unique candidate paths",
        why,
        highlight: /data|map/,
        mark: /rowCount/,
      });
      return [
        example(
          base,
          "Helper and duplicate",
          "The duplicate map.js counts once. The _FIXTURE.js suffix identifies a helper, so it does not count. Each group lists up to eight example paths.",
        ),
        example(
          base.map((p) => p.replace("data_FIXTURE.js", "data.js")),
          "Helper renamed",
          "Without the helper suffix, data.js counts as another Array candidate. The tool only sees paths, so it cannot tell whether the file actually contains a test.",
        ),
      ];
    })(),
    finding: "Choose inventory or existing reports",
    facts: [
      "For a real checkout, list tracked Test262 files and pipe the paths into the inventory command. Record the upstream commit with <code>git -C /path/to/test262 rev-parse HEAD</code> so later inventories can be compared at the same revision.",
      "The inventory groups paths using naming rules. A path containing <code>bigint</code> takes the BigInt group before the Array rule is considered. These groups help select a slice to investigate. They cannot show which tests pass or whether one test exercises several features.",
      "To combine existing observations, run <code>node packages/test262/src/cli.ts first.json second.json</code>. Each file needs a full <code>test262Revision</code> commit ID and a <code>rows</code> array. Each row needs a <code>file</code> under <code>test/</code>, a <code>verdict</code> such as <code>native-blocked</code>, and a <code>reason</code> string.",
      "Report summaries recompute counts from rows and group non-passing rows by diagnostic and path. They reject mixed revisions and duplicate files. A <code>pass</code> counts in the totals but does not appear in failure clusters. Policy skips and unimplemented cases retain separate verdict counts.",
      "Classification is heuristic and depends on the supplied diagnostic. A hard failure or a typed-lane boundary leak gets priority over a broader feature group. Inspect the original run and a minimal reproducer before choosing a fix. The execution harness and upstream suite are separate.",
    ],
    try: "Classify a small file list",
    requires:
      "Use Node 26.9.0 from the Hylo checkout. This synthetic example needs no upstream checkout or package installation. For a full inventory, replace the printf command with git -C /path/to/test262 ls-files -- 'test/*.js'.",
    cmd: "printf '%s\\n' test/built-ins/Array/map.js test/built-ins/Array/map.js test/built-ins/Array/data_FIXTURE.js test/built-ins/Number/isFinite.js | node packages/test262/src/cli.ts --inventory",
    links: [
      ["packages/test262/README.md", "Inventory and report input formats"],
      ["packages/test262/src/cli.ts", "CLI input and error handling"],
      ["packages/test262/src/index.ts", "Validation and summary API"],
      ["packages/test262/src/classifier.ts", "Path and diagnostic classification rules"],
      ["packages/test262/test/inputs.test.ts", "Tests for duplicates, revisions and fixtures"],
      ["packages/test262/test/classifier.test.ts", "Tests for classification and priority"],
    ],
    investigation:
      "If a path or diagnostic lands in an unhelpful group, share the path, verdict, reason and expected group. Include the Test262 revision and a regression test. Keep private reports out of public issues.",
  },
  benchmarksPage,
];
