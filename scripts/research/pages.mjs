import { readFileSync } from "node:fs";
import { scratch } from "./scratch.mjs";
import { excerpts } from "./vector-workload.mjs";
import { evidencePath, performance } from "./vector-evidence.mjs";
import { summarizeTest262Inventory } from "../../packages/test262/src/index.ts";
import { makeRaf } from "../../packages/ubrowser/core.ts";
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
function observe(escapes) {
  const data = escapes ? scratch.exposed : scratch.local;
  const { value, distinctObjects } = data.results[1].after;
  return job(
    escapes ? "Save every object" : "Keep it local",
    data.input,
    data.output,
    `step([3, 3], log) → ${value}   ·   ${distinctObjects} distinct objects saved`,
    escapes
      ? "Both objects contain −3. Saving them makes their identities visible. A caller could change the first object and inspect the second, so Hylo keeps the object literal."
      : "The loop only reads one field. Hylo evaluates the expression once per iteration and uses that local value twice. Try saving the object on every pass.",
    /const d =|log.push/,
    /let __hylo|const d =|log.push/,
  );
}
function schedule(cancel) {
  const raf = makeRaf();
  const events = [];
  raf.requestAnimationFrame(() => {
    if (cancel) raf.cancelAnimationFrame(later);
    raf.requestAnimationFrame((t) => events.push(t));
  });
  const later = raf.requestAnimationFrame((t) => events.push(t));
  raf.drain(1);
  const first = [...events];
  raf.drain(2);
  const input = `const frames = [];
const add = t => frames.push(t);
raf.requestAnimationFrame(() => {
${cancel ? "  raf.cancelAnimationFrame(later);\n" : ""}  raf.requestAnimationFrame(add);
});
const later = raf.requestAnimationFrame(add);
raf.drain(1);
raf.drain(2);`;
  return job(
    cancel ? "Cancel it" : "Let both run",
    input,
    `After drain(1)   ${JSON.stringify(first)}\nAfter drain(2)   ${JSON.stringify(events)}`,
    `${events.length} timestamps recorded`,
    cancel
      ? "The first callback cancels the second while the queue is draining. Its replacement runs at time 2."
      : "The first callback schedules another one. Work added during a frame waits until the next frame, even if the host is still draining the queue.",
    /cancelAnimationFrame|const later/,
    /drain/,
  );
}
function inventory(fixture) {
  const list = [
    "test/built-ins/Array/map.js",
    `test/built-ins/Array/data${fixture ? "_FIXTURE" : ""}.js`,
  ];
  const result = summarizeTest262Inventory(list);
  return job(
    fixture ? "With a helper" : "Two test files",
    list.join("\n"),
    JSON.stringify(result, null, 2),
    `${result[0].rowCount} counted   ·   0 executed`,
    fixture
      ? "The suffix identifies support code. Counting every JavaScript file in this directory would double the apparent test count."
      : "Removing the helper suffix gives the inventory two candidate paths. The classifier knows nothing about the assertions inside.",
    /data/,
    /rowCount/,
  );
}
const squares = read("packages/cli/examples/squares.ts");
const llvm = "entry:\n  ret double 5.500000e+01, !dbg !6";
const gradient = read("native/shader/testdata/bake-scene.ts")
  .split("  return ")[1]
  .trim()
  .split("\n")[0];
export const pages = [
  {
    id: "index",
    nav: "Overview",
    title: "Experimental TypeScript compiler",
    intro:
      "Hylo is a collection of compiler and runtime tools for TypeScript, games and Canvas applications on the web and on native hosts. Optimize JavaScript in your bundler, compile supported TypeScript functions to native executables, bake three.js shaders and supply browser-style animation and input through μBrowser.",
    demo: "Vector addition",
    inLabel: "TypeScript excerpt",
    outLabel: "Emitted JavaScript excerpt",
    prompt:
      "Vector arithmetic often creates temporary objects during each update. Hylo can eliminate them when only their fields are used. This benchmark creates four vectors in each of 262,144 loop iterations.",
    cases: [
      job(
        "Scratch elision",
        excerpts.input,
        excerpts.output,
        `${performance.objectConstructions.toLocaleString("en-US")} temporary vector constructions removed per run`,
        "The optimizer replaces the fields of all four vector records with local variables, keeping the arithmetic and f32 rounding intact. The emitted values use the compiler's generated names.",
        /(?:const c|Math.fround)/,
        /__hylo_s2_/,
      ),
    ],
    finding: "Vector arithmetic benchmark",
    facts: [
      `<strong>${performance.reduction}% less execution time.</strong> The median fell from ${performance.original.toFixed(2)} ms to ${performance.hylo.toFixed(2)} ms per execution on an ${performance.environment.cpu} running Node ${performance.environment.node}. Both configurations start from the same TypeScript, with scratch elision enabled for the optimized build.`,
      `Every execution returned <code>${performance.expected}</code>. Each configuration includes ${performance.samples} timing samples over ${performance.processes} separate processes. Each sample averages ${performance.callsPerSample} executions after ${performance.warmup} warm-up calls. The comparison uses JavaScript output in both variants.`,
    ],
    try: "Run the benchmark",
    requires:
      "Use Bun 1.3.14 and Node 26.9.0 from the Hylo checkout. The benchmark alternates original and optimized processes and checks the result of every timed call.",
    cmd: "bun run bootstrap\nnode scripts/research/vector-benchmark.mjs",
    links: [
      ["benchmarks/workloads/simd-vec4f/sim.ts", "Vector workload"],
      [evidencePath, "All timing samples"],
      ["scripts/research/vector-benchmark.mjs", "Measurement runner"],
      ["packages/core/src/passes/scratch-elision.ts", "Scratch elision pass"],
    ],
  },
  {
    id: "optimizer",
    nav: "Optimizer",
    category: "TypeScript to JavaScript",
    title: "TypeScript optimizer",
    intro: `The optimizer transforms TypeScript into JavaScript. It can eliminate temporary records, fold constants, inline functions and simplify loops. In our four-component vector benchmark, replacing four local records reduced median execution time by ${performance.reduction}% on Node.`,
    caption: "One object · Two possible uses",
    demo: "Does the caller get a reference?",
    inLabel: "TypeScript",
    outLabel: "JavaScript",
    prompt:
      "A loop squares two equal values. We expect the sum to stay the same even when we save the objects. <strong>Can Hylo still remove them?</strong>",
    cases: [observe(false), observe(true)],
    finding: "Object identity",
    facts: [
      "For <code>[3, 3]</code>, the original and emitted functions both returned <strong>18</strong>. With logging enabled, both left two distinct objects in the array. Reusing one object would have returned the right number and changed the program.",
      "Hylo records a reason for each decision. Here it stopped because the object <code>escapes via a call argument</code>. This example enables the scratch-elision pass explicitly. The default pipeline performs no optional rewrites.",
    ],
    try: "Run both cases",
    requires:
      "From the checkout after <code>bun run bootstrap</code>. Node checks the returned value, saved fields and distinct object count on three input arrays.",
    cmd: "node scripts/research/scratch.mjs",
    links: [
      ["packages/core/src/transform.ts", "Choose optimizer passes"],
      ["scripts/research/scratch.mjs", "Run the displayed inputs"],
      ["packages/core/src/analysis/escape.ts", "Trace escaping references"],
    ],
  },
  {
    id: "plugins",
    nav: "Bundler plugins",
    category: "Bun · Vite · Rollup",
    title: "Bundler plugins",
    intro:
      "Hylo’s plugins put the compiler inside your existing build. You choose which files and optimizations to enable. The plugins pass the rewritten JavaScript back to Bun, Vite or Rollup.",
    caption: "Bun build · One in-memory module",
    demo: "What reaches the bundle?",
    inLabel: "TypeScript file",
    outLabel: "Bun output",
    prompt:
      "Bundlers can fold arithmetic on their own. <strong>How do we know Hylo did it?</strong> The plugin reports its decision before Bun writes the bundle.",
    cases: [
      job(
        "Build",
        "const answer: number = 6 * 7;\nconsole.log(answer);",
        "// example.ts\nvar answer = 42;\nconsole.log(answer);",
        "Hylo decision   ·   constant-fold applied",
        "The example enables the simplification pass. The decision identifies who folded the expression. A result of 42 by itself would not tell us.",
        /6 \*/,
        /42/,
      ),
    ],
    finding: "Bundle comparison",
    facts: [
      "The Vite and Bun plugins each built the particle simulation with optimization off and on. All four bundles matched the Node reference in both Node and Hermes. Both optimized builds recorded the removal of the temporary direction object.",
      "We also traced an operand through Rollup’s source map back to line 2, column 9 of the TypeScript input. Bun maps the transformed module to the emitted JavaScript. Both plugins leave JSX and TSX to the host.",
    ],
    try: "Build a module",
    requires:
      "Use Bun 1.3.14 from a bootstrapped checkout. The example prints the decision and the bundle.",
    cmd: "bun examples/plugins/build.ts",
    links: [
      ["examples/plugins/build.ts", "Configure the Bun plugin"],
      ["packages/plugin-vite/src/index.ts", "Configure Vite or Rollup"],
      ["packages/plugin-vite/test/adapter.test.ts", "Inspect the mapped operand"],
      ["examples/three/verify.ts", "Compare the four bundles"],
    ],
  },
  {
    id: "shaders",
    nav: "Shaders",
    category: "three.js shader compiler",
    title: "Shader compiler",
    intro:
      "Hylo compiles supported three.js Shading Language (TSL) fragments to GPU programs ahead of time. The gradient below compiles to a 684-byte SPIR-V binary, which can be translated to four other shader formats.",
    caption: "Color interpolation · CPU preview",
    demo: "What can we bake ahead of time?",
    inLabel: "three.js TSL",
    outLabel: "Compiler output",
    prompt:
      "Drag across the gradient. The color changes with the horizontal coordinate, but <strong>the program that mixes the colors can stay the same</strong>.",
    cases: [
      job(
        "Fragment",
        gradient.replaceAll("), ", "),\n      "),
        "%v3 = spirv.CompositeConstruct\n  %v2, %v2, %v2 :\n  (f32, f32, f32) -> vector<3xf32>",
        "SPIR-V   ·   684 bytes",
        "This excerpt from the compiler’s intermediate code copies the horizontal coordinate into all three color channels. The mix operation uses that vector. The preview above computes the color formula on the CPU.",
        /uv/,
        /%v2/,
      ),
      job(
        "Vertex",
        gradient,
        "cannot bake vertex with the fragment emitter",
        "Unsupported stage",
        "The same graph requested as a vertex shader is rejected. Keep the runtime path available for unsupported graphs.",
        /uv/,
        /cannot/,
      ),
    ],
    finding: "Target formats",
    facts: [
      "The gradient compiled to <strong>684 bytes of SPIR-V</strong>. After validation, SPIRV-Cross produced GLSL, ESSL, HLSL and MSL. The GLSL file contained <code>vec3(vUv.x)</code>.",
    ],
    investigation:
      "Try validating DXIL with DXC, or run the baked fragment and three.js runtime material on the same GPU and compare their pixels. Help extend the fragment emitter to vertex and compute stages, derivatives and index operations.",
    try: "Bake the gradient",
    requires:
      "Use a bootstrapped checkout on macOS with LLVM 22, MLIR and Zig 0.15. Baking executes the supplied module. Use sources you trust.",
    cmd: "bun run example:shader",
    links: [
      ["native/shader/testdata/bake-scene.ts", "Open the gradient source"],
      ["native/shader/README.md", "Install the toolchain and inspect the manifest"],
      ["scripts/optional-tools.md", "Add validation and translation tools"],
    ],
  },
  {
    id: "native",
    nav: "Native compiler",
    category: "TypeScript to native code",
    title: "Native compiler",
    intro:
      "Hylo’s native compiler uses LLVM and a Zig runtime to build a program you can run outside Node. Start with a small calculation. How many instructions should survive if every input is known?",
    caption: "Sum of squares · 1 + 4 + 9 + 16 + 25 = 55",
    demo: "Where did the loop go?",
    inLabel: "TypeScript",
    outLabel: "Optimized LLVM IR",
    prompt:
      "The loop adds the squares of the first five integers. <strong>We expect the compiler to work out the answer before the program runs.</strong>",
    cases: [
      job(
        "Check against Node",
        squares,
        llvm,
        "Native 55   ·   Node 55",
        "The optimized entry block returns a constant. The loop is gone. The compiler’s intermediate code uses scientific notation for 55.",
        /for /,
        /ret/,
      ),
      job(
        "Expect 56",
        squares,
        llvm,
        "Native result 55 did not match expected 56.",
        "Changing the expected value changed the check. The compiler still emitted 55 and the command exited with status 1.",
        /for /,
        /ret/,
      ),
    ],
    finding: "Native output",
    facts: [
      "The frontend initially emitted a loop with a multiplication and an addition. After optimization, the native entry point returned <code>55</code> directly. We changed the expected result to 56 and found the same return instruction.",
      "The CLI compares the integer return values of a synchronous zero-argument function.",
    ],
    investigation:
      "A captured-string conversion returned −1 instead of 1, and a length read after a nullish string selection crashed. Read the known cases in the native compiler guide and contribute a minimal regression or runtime fix.",
    try: "Compile and run the function",
    requires:
      "Use trusted code in a test environment. The experimental compiler has known wrong results and crashes. The command runs the input in Node and runs a native executable. Install Rust, LLVM 22 and Zig 0.15 before using a bootstrapped checkout.",
    cmd: "bun run native-run --entry packages/cli/examples/squares.ts",
    links: [
      ["packages/cli/README.md", "Build without executing the file"],
      ["native/README.md", "Install the native tools and review known failures"],
      ["native/compiler/src/inkwell_backend.rs", "Inspect LLVM emission"],
      ["native/runtime/src/hylo_arena.zig", "Read the arena allocator"],
    ],
  },
  {
    id: "ubrowser",
    nav: "μBrowser",
    category: "Portable TypeScript library",
    title: "μBrowser",
    intro:
      "μBrowser gives code written for a browser a frame clock and input events inside another host. Your app supplies the window, display and services. You decide when each frame runs.",
    caption: "A host update after a pointer move",
    demo: "Two callbacks share one frame",
    inLabel: "Host code",
    outLabel: "Frame timestamps",
    prompt:
      "Your app cancels a pending animation while a frame is already in progress. <strong>Should the canceled callback still fire?</strong>",
    cases: [schedule(false), schedule(true)],
    finding: "Frame scheduling",
    facts: [
      "We take a snapshot of the scheduled IDs so a callback can’t run its own replacement immediately. We look each ID up again before calling it, so a cancellation still takes effect during that frame.",
      "The standalone headless host produced <code>present → pointermove → frame 16 → present</code>. The host supplies the platform interfaces.",
    ],
    investigation:
      "Build a graphics host that implements the platform interfaces, or contribute a host for image and network services.",
    try: "Drive two frames in Node",
    requires: "Use Node 26.9.0 from the repository root. This example has no runtime dependencies.",
    cmd: "node examples/ubrowser/node.ts",
    links: [
      ["packages/ubrowser/core.ts", "Inspect the library and platform contract"],
      ["examples/ubrowser/node.ts", "Inspect the separate host"],
      ["packages/ubrowser/test/core.test.ts", "Check same-frame cancellation"],
      ["packages/ubrowser/LICENSE", "Read the BSD 3-Clause license"],
    ],
  },
  {
    id: "test262",
    nav: "Test262",
    category: "ECMAScript research tools",
    title: "Test262 analysis",
    intro:
      "Hylo’s Test262 tool groups JavaScript language tests by feature. Use it to see what a suite covers before running it, or to organize failures from an existing run.",
    caption: "A two-path example with one helper",
    demo: "Which paths count?",
    inLabel: "Synthetic paths",
    outLabel: "Inventory JSON",
    prompt:
      "One file tests an array method. Another supplies data. <strong>Counting both as tests would double the inventory.</strong>",
    cases: [inventory(true), inventory(false)],
    finding: "Inventory counts",
    facts: [
      "The inventory ignores duplicate paths and files ending in <code>_FIXTURE.js</code>. On these two synthetic paths the count changes from one to two when the suffix changes.",
      "The report reader rejects mixed Test262 revisions and keeps unimplemented rows separate. The path inventory counts candidates using feature heuristics.",
    ],
    investigation:
      "Contribute a misclassified path with its expected feature group. The inventory and report tools classify tests and observations from external runs, while the full native execution scorer remains under development.",
    try: "Classify the two paths",
    requires: "Use Node 26.9.0. No upstream checkout is needed for this example.",
    cmd: "printf '%s\\n' test/built-ins/Array/{map,data_FIXTURE}.js | node packages/test262/src/cli.ts --inventory",
    links: [
      ["packages/test262/README.md", "Use an external checkout"],
      ["packages/test262/src/classifier.ts", "Inspect the grouping rules"],
    ],
  },
  {
    id: "benchmarks",
    nav: "Benchmarks",
    category: "Benchmark inputs",
    title: "Benchmarks",
    intro: `The vector arithmetic workload took ${performance.reduction}% less time with scratch elision in our Node measurement. The repository also provides ten TypeScript kernels ported from Perry with checked Node reference results for compiler comparisons.`,
    caption: "Recursive calls for fib(5) · Illustrative tree",
    demo: "What counts as the answer?",
    inLabel: "TypeScript excerpt",
    outLabel: "Checked output",
    prompt:
      "Two runs often take different amounts of time. <strong>The result of the calculation should stay the same.</strong>",
    cases: [
      job(
        "Fibonacci",
        read("benchmarks/synthetic/fibonacci.ts").split("const start")[0].trim() +
          "\n…\nconst result = fib(N);",
        "fibonacci fib(40):102334155",
        "Node   ·   102,334,155",
        "Each call splits into two smaller calls until the input reaches zero or one. The check compares the exact integer and ignores the timing line.",
        /const N/,
        /102334155/,
      ),
    ],
    finding: "Checksum verification",
    facts: [
      "All ten inputs matched their fixed Node results. A test changed the last printed digit of a floating-point result from 6 to 5. The runner rejected it. A different elapsed time passed.",
      "These kernels are ports from Perry. The object creation case uses a typed factory in place of a class. Use their reference results when trying a compiler comparison.",
    ],
    investigation:
      "Bring a small self-contained workload from a real application, with its source, reference result and reproducible measurement. We are particularly interested in game loops and graphics kernels.",
    try: "Check all ten inputs",
    requires: "Use Node 26.9.0. The largest array cases allocate ten million entries each.",
    cmd: "node benchmarks/check-synthetic.ts",
    links: [
      ["benchmarks/README.md", "Trace each port to its Perry source"],
      ["benchmarks/check-synthetic.test.ts", "Try an incorrect result"],
      ["benchmarks/synthetic/LICENSE", "Read the Perry notice"],
    ],
  },
];
