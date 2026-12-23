import { readFileSync } from "node:fs";

const nativePath = "benchmarks/workloads/native-research/reference.json";
const shaderPath = "benchmarks/workloads/shader-research/reference.json";
const native = JSON.parse(readFileSync(nativePath, "utf8"));
const shader = JSON.parse(readFileSync(shaderPath, "utf8"));
const repo = "https://github.com/thejustinwalsh/hylo";
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const timing = (id) => {
  const { results, repeat } = native.results[id];
  const node = median(results.map((r) => r.nodeMs));
  const compiled = median(results.map((r) => r.nativeMs));
  return { node, compiled, repeat, speedup: node / compiled };
};
const times = ["rng", "stream", "arena"]
  .map((id) => ({ id, ...timing(id) }))
  .sort((a, b) => b.speedup - a.speedup);
const nativeTitles = {
  rng: "xoshiro256++ random numbers",
  stream: "Streaming numeric records",
  arena: "Frame-local arrays",
};
const timeText = (id) => {
  const t = timing(id);
  return `${t.speedup.toFixed(1)}× faster · ${t.node.toFixed(3)} ms → ${t.compiled.toFixed(3)} ms`;
};
const result = (id) => {
  const r = native.results[id];
  return `Node and native both returned ${r.expected.toLocaleString("en-US")}.`;
};
const nativeEntry = (id, title, description, impact, detail, sourceId = id) => ({
  id,
  title,
  description,
  impact,
  detail,
  input: native.parts[id].input,
  output: native.parts[id].output,
  inLabel: "TypeScript excerpt",
  outLabel: "Optimized LLVM IR excerpt",
  source: native.results[sourceId].source,
  reference: nativePath,
});
export const nativeResearch = [
  nativeEntry(
    "rng",
    "64-bit random number generation",
    "The experimental xoshiro256++ intrinsic lowers the 64-bit state transitions and rotations of the supplied JavaScript reference to native integer operations.",
    timeText("rng"),
    `512 iterations call the nine-argument lane intrinsic ten times each. Hylo uses fixed-width i64 arithmetic, including LLVM’s funnel shift for rotation, instead of BigInt arithmetic in the reference helper. This is an explicit intrinsic for that algorithm. ${result("rng")}`,
  ),
  nativeEntry(
    "stream",
    "Structure-of-arrays layout and loop vectorization",
    "A simulation updates a collection of numeric records. Hylo stores each field in a contiguous stream, then LLVM vectorizes the field loads, arithmetic and stores across independent cells.",
    timeText("stream"),
    `4096 cells × 64 steps = 262,144 cell updates. The emitted vector loop handles four cells per iteration, using two pairs of f64 lanes. It retains a scalar remainder. The selected layout eliminates the object-property lookup path from the update. ${result("stream")}`,
  ),
  nativeEntry(
    "arena",
    "Frame-local arena reuse",
    "A simulation constructs and discards a temporary array every frame. Hylo proves the array does not escape the frame and restores the arena offset after use.",
    timeText("arena"),
    `2,000 temporary arrays of 48 values. The emitted frame allocates 51 double-sized slots including its header, then restores the previous offset. Peak transient space is 51 slots (408 bytes) instead of 102,000 slots (816,000 bytes) if every frame's allocation remained live in the bump arena. The array is still materialized each frame. ${result("arena")}`,
  ),
  nativeEntry(
    "scalar",
    "Scalar replacement and helper inlining",
    "A helper builds a local object solely to read its fields. The compiler carries those fields as numeric values and LLVM inlines the arithmetic into the caller.",
    "100 temporary record constructions removed",
    `The emitted energy function contains three multiplies and two adds, with zero record allocations, field loads or dynamic runtime calls. The caller executes the computation 100 times. ${result("scalar")}`,
  ),
  nativeEntry(
    "simd",
    "Four-lane SIMD vector arithmetic",
    "Four-component f32 vectors with explicitly rounded stores are represented as packed LLVM vectors.",
    "4 scalar additions + 4 scalar multiplies → 2 packed operations",
    `The two packed operations cover all four components each time through 262,144 inner iterations. That is 1,572,864 fewer arithmetic instruction instances at the LLVM IR level. The final scalar accumulation is separate. ${result("simd")}`,
  ),
  nativeEntry(
    "integer",
    "Integer arithmetic and integer calling convention",
    "A linear congruential generator uses 32-bit modular arithmetic. Hylo selects an integer ABI for the helper and LLVM emits direct integer instructions.",
    "32-bit multiply, add and zero extension",
    `The helper’s signature takes and returns i64, while its arithmetic wraps in i32. Its body needs zero floating-point arithmetic, floating-point remainder or floating-point-to-integer conversions. ${result("integer")}`,
  ),
  nativeEntry(
    "guard",
    "Guarded numeric loop specialization (SBBV)",
    "A value arrives through a dynamic object property. Hylo emits a type guard outside the loop and a specialized numeric path alongside the generic path.",
    "8 number conversions → 1 on the specialized path",
    `The numeric path calls the conversion once and reuses the result across all eight additions. The generic path retains per-use conversion. This example demonstrates implemented loop specialization. ${result("guard")}`,
  ),
  nativeEntry(
    "parallel",
    "Automatic parallel dispatch",
    "Independent cell updates become an outlined chunk function. The backend selects the serial or parallel path based on the estimated work and trip count.",
    "4,096 independent cell updates per step",
    `For this compute-bound loop, trips above 512 dispatch to the worker pool. All 128 steps produced ${native.results.parallel.expected.toLocaleString("en-US")} with one, two and four workers and in Node. Parallel execution distributes work; a speedup is an open measurement.`,
  ),
  nativeEntry(
    "worker",
    "Per-worker arena allocation",
    "Each independent cell update builds a small scratch array. A dispatched chunk uses its own worker arena and resets its offset for each cell.",
    "524,288 iteration-local scratch arrays over 128 steps",
    "The generated chunk gets a worker-specific base pointer and offset cell. Reusing that storage avoids sharing a bump pointer with other workers. The array allocation and arithmetic remain local to each worker.",
    "parallel",
  ),
  nativeEntry(
    "generic",
    "Generic specialization and enumeration removal",
    "Closed-world call shapes provide the keys of a record passed into a generic helper. Hylo specializes the helper for each shape.",
    "2 shape-specific helpers · 5 enumeration iterations eliminated",
    `LLVM reduces each specialized counting helper to its constant result. The caller still constructs the source records in this example. ${result("generic")}`,
  ),
  nativeEntry(
    "typed",
    "Direct indexed array lowering",
    "A fixed-size Int32Array is lowered through the native dense-array path, using direct address calculations for indexed access.",
    "64 indexed stores and 64 indexed reads use the native array path",
    `The excerpt shows address calculations in the emitted LLVM representation. This example uses double-sized arena slots with integer coercions. ${result("typed")}`,
  ),
  nativeEntry(
    "dense",
    "Bounded arrays and length-store elision",
    "A closed numeric array is populated in a counted loop. Hylo reserves the required capacity, carries an integer index and elides length updates when the array's length is never observed.",
    "128 element writes · 128 length updates eliminated",
    `The arena reserves 131 slots for 128 values and the three-slot header. The loop writes directly to the payload with no length-header check or update. The later reads also use an integer address index. ${result("dense")}`,
  ),
  {
    ...nativeEntry(
      "containers",
      "Map and Set capacity inference",
      "Closed counted insertion loops tell the native compiler a bound on the number of entries. Hylo reserves capacity up front for each container.",
      "16 Map slots and 32 Set slots inferred",
      `The Set receives 32 insertion attempts for 16 distinct keys. The emitted frontend IR records a conservative bound for those attempts. ${result("containers")}`,
    ),
    outLabel: "Emitted frontend IR excerpt",
  },
  nativeEntry(
    "container-lookup",
    "Deletion-free container lookup",
    "When a closed program has no Map or Set delete operations, native lookup can omit the deleted-entry state and directly carry the result through control flow.",
    "Tombstone-state checks and lookup result-slot traffic eliminated",
    `The Set membership probe compares occupancy and key and merges the boolean directly in a phi. The Map lookup retains its value semantics. The backend also omits reinsertion-order updates from the no-delete path. ${result("containers")}`,
    "containers",
  ),
  nativeEntry(
    "steering",
    "Branchless scalar field selection",
    "A simulation selects two scalar steering parameters from a pure if/else. Hylo converts the field assignments to conditional values and LLVM combines their arithmetic.",
    "128 conditional branches in the helper reduced to select operations",
    `The helper contains one integer mask, comparison and select between the two numeric outcomes. It has no conditional branch or record allocation. ${result("steering")}`,
  ),
  nativeEntry(
    "constant",
    "Constant folding and loop elimination",
    "A loop with fixed inputs computes the sum of the first five squares. LLVM resolves the whole computation at compile time.",
    "5 multiplications, 5 accumulator additions and loop control removed",
    `The optimized entry is a single constant return. ${result("constant")}`,
  ),
];
export function nativeHero() {
  return `<figure class="vector-comparison"><figcaption class="chart-heading">Native execution time compared with Node</figcaption>
    ${times
      .map(
        (
          t,
        ) => `<div class="chart-result compact"><strong>${t.speedup.toFixed(1)}×</strong><span>${nativeTitles[t.id]}</span></div>
      <div class="bar-label"><span>Node</span><strong>${t.node.toFixed(3)} ms</strong></div><div class="comparison-track"><div class="comparison-bar before" style="width:100%"></div></div>
      <div class="bar-label"><span>Native</span><strong>${t.compiled.toFixed(3)} ms</strong></div><div class="comparison-track"><div class="comparison-bar after" style="width:${((100 * t.compiled) / t.node).toFixed(2)}%"></div></div>`,
      )
      .join("")}
    <p class="chart-note">${native.environment.cpu} · Node ${native.environment.node.slice(1)} · LLVM ${native.environment.llvm} · Zig ${native.environment.zig}. Median of five trials per workload. Native includes process startup amortized over 120 or 200 executions. Node is warmed up. Compilation excluded. All integer checksums matched.</p>
    <a class="chart-link" href="${repo}/blob/HEAD/${nativePath}">Raw timing samples and emitted code ↗</a></figure>`;
}
const s = shader.shaderCases;
const glslBody = (id) => s[id].glsl.trim();
const moduleLines = (module, regex) =>
  module
    .split("\n")
    .filter((line) => regex.test(line))
    .join("\n");
const shaderEntry = (
  id,
  title,
  description,
  impact,
  detail,
  input,
  output,
  outLabel = "Emitted GLSL 450",
) => ({
  id,
  title,
  description,
  impact,
  detail,
  input,
  output,
  inLabel: "TSL / TypeScript excerpt",
  outLabel,
  source: "scripts/research/shader-evidence.ts",
  reference: shaderPath,
});
const sharedBefore = s.separate.ops["GL.Sin"] + s.separate.ops.FMul;
const sharedAfter = s.shared.ops["GL.Sin"] + s.shared.ops.FMul;
export const shaderResearch = [
  shaderEntry(
    "shared",
    "Shared shader expressions",
    "A material uses one computed wave for three color channels. The composer lowers a shared TSL node once and reuses the emitted value.",
    `${sharedBefore} → ${sharedAfter} arithmetic operations per fragment · ${s.separate.bytes} → ${s.shared.bytes} bytes of SPIR-V`,
    "The separate-node graph emits three multiplies and three sine operations. Reusing a TSL node emits one multiply and one sine. Both artifacts pass spirv-val. These counts describe the emitted shader before device driver optimization.",
    s.shared.source,
    glslBody("shared"),
  ),
  shaderEntry(
    "precompiled",
    "Precompiled shader binding",
    "At the backend’s program creation seam, a verified artifact can take the place of runtime shader source compilation.",
    "100 of 100 source-compiler calls bypassed",
    "The recording backend received 100 precompiled module loads and zero source compiler calls for matching graph keys. A missing key reached the original compiler once. This test exercises the adapter with a fake device; real driver and GPU startup timings remain open.",
    'installShaderInterception(backend, interceptor, {\n  graphKeyOf: program => program.name === "known"\n    ? compiled.graphKey : undefined\n});',
    JSON.stringify(shader.intercept, null, 2),
    "Measured adapter calls",
  ),
  shaderEntry(
    "materialize",
    "Memoized shader function expansion",
    "A TSL once() function can be called from multiple graph locations. The materializer expands the shared function once before capturing its computation.",
    `${shader.materialization.calls} call sites → ${shader.materialization.expansions} build-time function expansion`,
    "In the isolated materializer and emitter experiment, the resulting graph contains one sine operation shared by three channels. The full bake gate still requires coverage of the material’s nodes.",
    "const wave = T.Fn(() => {\n  expansions++;\n  return T.sin(T.uv().x);\n}).once();\nconst lazyRoot = T.vec4(wave(), wave(), wave(), 1);",
    moduleLines(shader.materialization.module, /spirv.GL.Sin|spirv.CompositeConstruct/),
    "Emitted MLIR SPIR-V excerpt",
  ),
  shaderEntry(
    "uv-load",
    "Shared texture-coordinate input",
    "Two component reads and their product reuse the same fragment input instead of emitting independent loads for each reference.",
    "1 UV input declaration and 1 UV vector load",
    `The compiler reads the two components from one loaded vector. The generated fragment is ${s.uv.bytes} bytes and passes spirv-val.`,
    s.uv.source,
    moduleLines(
      s.uv.module,
      /@vUv|spirv.Load|spirv.CompositeExtract|spirv.FMul|spirv.CompositeConstruct/,
    ),
    "Emitted MLIR SPIR-V excerpt",
  ),
  shaderEntry(
    "builtin-reuse",
    "Shared built-in shader inputs",
    "The lower-level emitter declares the fragment front-facing flag and screen coordinates once per module, even when multiple channels consume them.",
    "2 facing reads share 1 declaration · 3 screen-coordinate reads share 1 declaration",
    "Both isolated shader fragments validate with spirv-val. The full bake gate still has coverage work for these node classes.",
    "T.vec4(T.frontFacing, T.frontFacing, T.float(0), T.float(1));\nT.vec4(T.screenCoordinate.x, T.screenCoordinate.x,\n       T.screenCoordinate.y, T.float(1));",
    moduleLines(
      shader.isolated.facing.module,
      /spirv.GlobalVariable .*built_in|spirv.Select|spirv.CompositeConstruct/,
    ) +
      "\n\n" +
      moduleLines(
        shader.isolated.screen.module,
        /spirv.GlobalVariable .*built_in|spirv.CompositeExtract|spirv.CompositeConstruct/,
      ),
    "Emitted MLIR SPIR-V excerpts",
  ),
  shaderEntry(
    "gradient",
    "Vector interpolation and native GPU operations",
    "TSL color interpolation is expressed directly as one vector mix operation in the shader intermediate representation.",
    `1 RGB mix operation · ${s.gradient.bytes} byte SPIR-V fragment`,
    "The compiler broadcasts UV.x to three lanes and emits FMix over the colors. The emitted module passes spirv-val and translates to GLSL.",
    s.gradient.source,
    moduleLines(s.gradient.module, /spirv.CompositeExtract|spirv.CompositeConstruct|spirv.GL.FMix/),
    "Emitted MLIR SPIR-V excerpt",
  ),
  shaderEntry(
    "artifact-reuse",
    "Content-addressed shader artifacts",
    "Two manifest entries can reference the same artifact when its bytes, target and shader stage match.",
    `${shader.artifactReuse.records * shader.artifactReuse.targets} logical outputs → ${shader.artifactReuse.files} distinct files`,
    "Both graph keys resolve to the same file per target. The manifest stores the payload digest; the resolver verifies it when loading. The current build still runs translation per input.",
    'const build = buildShaderManifest([\n  compiled,\n  { ...compiled, name: "same-payload", graphKey: "second-key" }\n], outDir);',
    JSON.stringify(shader.artifactReuse.examples, null, 2),
    "Vulkan manifest records",
  ),
  shaderEntry(
    "uniform-keys",
    "Stable shader keys under uniform updates",
    "A changing exposure value can be supplied as data while the shape of the shader graph stays fixed.",
    "2 different uniform values · 1 unchanged graph key",
    "The three.js graph key is identical at exposure 0.2 and 0.9. The current bake gate refuses this graph because of UniformGroupNode coverage. The key experiment demonstrates the reuse opportunity.",
    s.uniform.source,
    JSON.stringify(shader.uniformKeys, null, 2),
    "Graph keys from three.js",
  ),
];
export function shaderHero() {
  return `<figure class="vector-comparison"><figcaption class="chart-heading">Shared expression in a fragment shader</figcaption>
    <div class="allocation-result"><strong>${Math.round(100 * (1 - sharedAfter / sharedBefore))}%</strong><span>fewer multiply and sine operations in emitted SPIR-V</span></div>
    <div class="bar-label"><span>Three separate expressions</span><strong>${s.separate.bytes} bytes</strong></div><div class="comparison-track"><div class="comparison-bar before" style="width:100%"></div></div>
    <div class="bar-label"><span>Shared expression</span><strong>${s.shared.bytes} bytes</strong></div><div class="comparison-track"><div class="comparison-bar after" style="width:${(100 * s.shared.bytes) / s.separate.bytes}%"></div></div>
    <p class="chart-note">three.js r${shader.three} · both binaries validated with spirv-val. Emitted code size and operation counts.</p>
    <a class="chart-link" href="${repo}/blob/HEAD/${shaderPath}">Source, both emitted shaders and validation measurements ↗</a></figure>`;
}
export const shaderSeparateSource = s.separate.source;
export const shaderSeparateOutput = glslBody("separate");
