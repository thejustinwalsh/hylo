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
      "Hylo bakes eligible three.js TSL material graphs into GPU shader artifacts before rendering. The gradient example emitted a 684-byte SPIR-V fragment in an in-memory check. A manifest identifies the artifact for a graph and target.",
    caption: "Color interpolation · CPU preview",
    demo: "Bake a gradient fragment",
    inLabel: "TSL source or bake descriptor",
    outLabel: "Compiler result",
    prompt:
      "The fragment mixes blue and orange using the horizontal texture coordinate. Move the slider to preview the formula on the CPU. The compiler extracts that coordinate and uses it for each color channel.",
    cases: [
      job(
        "Fragment",
        "export function gradient(T: Record<string, any>): unknown {\n  return T.mix(T.vec3(0.1, 0.2, 0.9), T.vec3(1.0, 0.45, 0.1), T.uv().x);\n}",
        '%uv_val = spirv.Load "Input" %uv_addr : vector<2xf32>\n%v0 = spirv.Constant dense<[1.000000000e-1, 2.000000000e-1, 9.000000000e-1]> : vector<3xf32>\n%v1 = spirv.Constant dense<[1.000000000e+0, 4.500000000e-1, 1.000000000e-1]> : vector<3xf32>\n%v2 = spirv.CompositeExtract %uv_val[0 : i32] : vector<2xf32>\n%v3 = spirv.CompositeConstruct %v2, %v2, %v2 : (f32, f32, f32) -> vector<3xf32>\n%v4 = spirv.GL.FMix %v0 : vector<3xf32>, %v1 : vector<3xf32>, %v3 : vector<3xf32> -> vector<3xf32>',
        "684 bytes of SPIR-V · fragment",
        "The output is an excerpt of the actual MLIR SPIR-V module before binary serialization. CompositeExtract reads UV.x, CompositeConstruct repeats it across RGB, and FMix blends the two constants. The in-memory bake returned a 684-byte binary with the SPIR-V magic word and a graph key.",
        /T\.mix|T\.vec3/,
        /spirv\.CompositeExtract|spirv\.CompositeConstruct|spirv\.GL\.FMix/,
      ),
      job(
        "Vertex request",
        '{\n  "tsl": "three/tsl",\n  "materials": [{\n    "name": "gradient",\n    "stage": "vertex",\n    "module": "./testdata/bake-scene.ts",\n    "export": "gradient"\n  }]\n}',
        '{\n  "name": "gradient",\n  "stage": "vertex",\n  "reason": "cannot bake vertex with the fragment emitter"\n}',
        "Fragment emitter rejects the vertex request",
        "Changing the descriptor stage to vertex makes the gate report a fallback. Keep the application’s runtime TSL path for unsupported graphs and stages.",
        /"stage"/,
        /"stage"|"reason"/,
      ),
    ],
    finding: "Use the baked artifact",
    facts: [
      "Run the bake from a trusted checkout. It executes the descriptor’s material builder and writes shaders.manifest.json alongside the artifacts. The manifest maps graph keys and stages to files with SHA-256 digests. ShaderResolver checks the digest when loading an artifact.",
      "Vulkan receives SPIR-V directly. With SPIRV-Cross installed, the fan-out can also produce GLSL, ESSL, HLSL and MSL. DXIL requires DXC and has additional signing constraints. Missing targets are reported and omitted from the manifest.",
      "The compiler currently supports eligible fragment graphs. Vertex and compute requests, unknown nodes and derivatives remain unsupported. Without spirv-val, validation checks only the SPIR-V magic word and alignment. The tests do not compare rendered pixels on a GPU.",
    ],
    investigation:
      "Compare a baked fragment with the runtime material on the same GPU and report any pixel differences. The emitter also has experimental bitcast and unbound-parameter paths that need further verification.",
    try: "Bake the gradient",
    requires:
      "Use macOS, Bun 1.3.14, Xcode Command Line Tools, LLVM 22 with MLIR, and Zig 0.15.x. Bootstrap the checkout first. Baking executes the supplied module, so use trusted sources. See the shader guide for toolchain paths and optional translators.",
    cmd: "bun run bootstrap\nbun run example:shader",
    links: [
      ["native/shader/testdata/bake-scene.ts", "Gradient builder"],
      ["native/shader/testdata/gradient.json", "Bake descriptor"],
      ["native/shader/README.md", "Bake and inspect the manifest"],
      ["native/shader/bake.ts", "Eligibility and emission"],
      ["native/shader/runtime/resolver.ts", "Resolve and verify artifacts"],
      ["scripts/optional-tools.md", "Install optional validation and translation tools"],
    ],
  },
  {
    id: "native",
    nav: "Native compiler",
    category: "TypeScript to native code",
    title: "Native compiler",
    intro:
      "Hylo’s experimental native compiler turns a TypeScript entry function into an executable linked with the Zig runtime. The CLI can compare its integer result with Node. The squares example returned 55 on both in a macOS arm64 run.",
    caption: "Sum of squares · 1 + 4 + 9 + 16 + 25 = 55",
    demo: "Compile and check a function",
    inLabel: "TypeScript source or CLI command",
    outLabel: "LLVM IR or CLI result",
    prompt:
      "The example sums the squares of 1 through 5. Hylo lowers the function to executable IR, then LLVM optimizes it and Zig links the program. The CLI runs the native executable and compares its integer result with a separate Node reference.",
    cases: [
      job(
        "Check against Node",
        "export function main(): number {\n  let sum = 0;\n  for (let i = 1; i <= 5; i++) sum += i * i;\n  return sum;\n}",
        "define noundef double @hylo_entry() local_unnamed_addr #0 !dbg !3 {\nentry:\n  ret double 5.500000e+01, !dbg !6\n}",
        "Native 55 · Node 55",
        "This excerpt is the optimized LLVM function from the checked build. LLVM reduced the loop to a return of 55. Running the executable and the Node reference both returned 55.",
        /for |sum \+=/,
        /ret double/,
      ),
      job(
        "Expect 56",
        "bun run native-run --entry packages/cli/examples/squares.ts --native-expected 56",
        "Native result 55 did not match expected 56.",
        "Exit status 1",
        "An explicit expected value skips the Node reference. The same program returned 55 and the CLI rejected the mismatch. The expected value does not change the function.",
        /native-expected/,
        /did not match/,
      ),
    ],
    finding: "Choose a build or a checked run",
    facts: [
      "Run <code>bun run native-run --entry path/to/file.ts</code> from the checkout root. Export a synchronous zero-argument function named <code>main</code>, or select one with <code>--entry-name</code>. The CLI writes frontend JSON and a native executable under <code>.reports/native</code> by default. Use <code>--native-out-dir</code> for a separate destination.",
      "Use <code>bun run native-build --entry path/to/file.ts</code> to link without evaluating the input or launching the executable. The lower-level <code>hylo-p2</code> CLI accepts executable JSON directly. The native guide documents its arithmetic fixture.",
      "Use trusted inputs in an isolated test environment. Run mode executes code in Node and launches the generated program. Each execution has a 45-second limit. The comparison checks one safe integer result, so it cannot establish equivalence of other effects or distinguish negative zero. Native results discard fractions.",
      "Strict ES2025 support is incomplete. A captured-string conversion returned −1 where Node returned 1, and a length read after nullish string selection crashed. Some constructs are refused during lowering or compilation. Keep a Node reference for every new case.",
    ],
    investigation:
      "Reduce a wrong result or crash to a small exported function and record the Node result, native result and toolchain versions. The native guide lists known cases to reproduce.",
    try: "Run the checked example",
    requires:
      "Use a C toolchain, Rust with Cargo, LLVM 22 and Zig 0.15.x. The wrapper locates Homebrew tools or accepts HYLO_LLVM_PREFIX and HYLO_ZIG_PREFIX. Bootstrap with Bun 1.3.14 and Node 26.9.0. The native guide also covers the JSON CLI without JavaScript dependencies.",
    cmd: "bun run bootstrap\nbun run native-run --entry packages/cli/examples/squares.ts",
    links: [
      ["packages/cli/README.md", "CLI options and scope"],
      ["packages/cli/examples/squares.ts", "Complete TypeScript input"],
      ["native/README.md", "Native toolchain, JSON example and known failures"],
      ["packages/cli/test/roundtrip.ts", "Check build, parity and mismatch behavior"],
      ["native/compiler/src/inkwell_backend.rs", "LLVM emission and native linking"],
      ["native/runtime/src/hylo_arena.zig", "Arena allocator"],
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
