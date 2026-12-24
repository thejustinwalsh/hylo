# Shader compiler

Hylo captures a three.js TSL graph and compiles eligible fragments to SPIR-V through MLIR. A manifest maps each graph key and stage to the emitted files.

## Bake a gradient

Use macOS, Bun 1.3.14, Xcode Command Line Tools and LLVM 22 with MLIR headers and libraries. The shared wrapper also checks Zig 0.15.x. Set `HYLO_LLVM_PREFIX` and `HYLO_ZIG_PREFIX` for custom installations. Run from the Hylo root.

```sh
bun run bootstrap
bun run build:shader
bash scripts/native-toolchain.sh bun native/shader/bake.ts native/shader/testdata/gradient.json .reports/gradient
```

Open `.reports/gradient/shaders.manifest.json` and follow `targets.vulkan.file` to the SPIR-V binary. The [descriptor](testdata/gradient.json) loads the [gradient builder](testdata/bake-scene.ts), which mixes two colors across the horizontal UV coordinate. Module specifiers resolve from [bake.ts](bake.ts). Baking executes the supplied modules.

## Compiler map

| Source                              | Role                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| [Capture](capture/capture-graph.ts) | Reads the graph key, operations and engine inputs.                                     |
| [Coverage](coverage/coverage.json)  | Records which three.js exports have supporting fixtures and which remain blocked.      |
| [Emitter](emit/compose.ts)          | Combines lowerings into a fragment module in MLIR's SPIR-V dialect.                    |
| [Serializer](src/hylo_mlir.cpp)     | Exposes MLIR serialization to Bun through a C interface.                               |
| [Targets](fanout.ts)                | Emits SPIR-V and translates it with [optional tools](../../scripts/optional-tools.md). |
| [Resolver](runtime/resolver.ts)     | Looks up artifacts and verifies their SHA-256 digests before use.                      |

## Evidence and limits

`bun run test:shader` exercises capture, fallback, emission, manifest integrity and 50 seeded manifest cases. With SPIRV-Cross and spirv-val on macOS, the gradient produced SPIR-V, GLSL, ESSL, HLSL and MSL. DXIL was unavailable. Without spirv-val the checks cover the magic word and word alignment only.

The matrix lists 631 exports in three.js 0.184.0, including 378 marked verified and 253 blocked. An export can pass on one input shape. The isolated probes try several shapes and may print diagnostics for rejected candidates. No device rendering or pixel comparison runs in this suite.

Vertex and compute requests, unknown node classes and unverified operations stay on the runtime path. Derivatives remain unsupported. Graph-only baking uses the graph key because it has no renderer-generated source.

The emitter refuses a graph that it cannot compile correctly, with an `UnsupportedShader` error, and the bake reports that shader as a fallback. It refuses three cases that it used to compile to a different result:

- A bitcast. Every value is an f32, which cannot carry the bits of an integer.
- A parameter that no call binds. There is no value to emit.
- A vertex, instance or draw index in a fragment module. The index exists only in the vertex stage. The [index lowering](emit/lower-index.ts) now reads the built-in of its scope, for a vertex emitter to use.

## Shaders of a native build

`hylo build` records the WGSL modules and pipelines that a game creates. Match-3D creates 49 modules, which make 30 fragment libraries and 20 vertex libraries. The game uses the built-in three.js materials, and three.js generates one WGSL module for a whole material. The TSL emitter above compiles none of them. `bun native/shader/inventory.ts <folder>` names what stops it for each.

[wgsl/](wgsl/) is a second route for these shaders. It reads the WGSL that three.js generated and writes Metal source directly.

| Source                        | Role                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------- |
| [Parser](wgsl/parse.ts)       | Reads the WGSL that three.js writes into a syntax tree.                                 |
| [Metal back end](wgsl/msl.ts) | Checks types and writes one Metal library for a fragment entry point.                   |
| [Pairing](wgsl/capture.ts)    | Pairs each fragment library that naga compiled with the WGSL module it reads most like. |
| [Comparison](wgsl/verify.ts)  | Renders naga's library and Hylo's on the GPU and compares every value.                  |
| [GPU tool](wgsl/metal-diff.m) | The Metal program that the comparison runs.                                             |

WGSL is the input because it is what the app holds at run time. It covers every three.js version and material, and naga's library for the same text defines the interface that the replacement must keep. A TSL graph of a whole material would need the lights, fog, tone mapping and instancing of the renderer to be rebuilt first.

The output takes the place of naga's library in [shaders.m](../../examples/ubrowser/webgpu/shaders.m). It has the same entry point, buffer, texture and sampler slots, struct layouts, loop bounds, index clamps and integer rules. The slots are read from the library that naga wrote.

```sh
bun native/shader/wgsl/verify.ts <shaders folder> [--out <shaders folder>] [--timing 5] [--json]
```

The comparison draws both libraries into 32-bit float targets with 12 sets of random uniforms, varyings and textures. A library passes only when every value of every target has the same bits in every set. `--out` writes the libraries that pass, and `hylo.json`, for the app to compile in place of naga's. Everything else stays on naga.

```sh
bun native/shader/wgsl/apply.ts <app folder> <executable name>
```

This does the whole step for an app that `hylo build` made. It records the app, runs the comparison, records again with the libraries that passed so that the archive holds their pipelines, and packs the result into the app. `hylo build` does not call it yet.

On the Match-3D recording, 25 of the 30 fragment libraries pass. Three large lit materials differ from naga by one unit in the last place in 1 to 3 of the 12 sets, so they stay on naga. Metal's fast math regroups their arithmetic in a different way. One module has an array constant and one calls `textureLoad`, which the compiler refuses. No vertex library is compiled yet.

The recording does not say which module a library came from. The pairing takes the module that binds the same resources and has the most names and numbers in common. When the pixels differ, the comparison tries the next most alike module. A wrong pair cannot pass, because the pixels decide.

The compiler refuses with `UnsupportedWgsl` instead of guessing. It refuses the vertex and compute stages, storage buffers, runtime-sized arrays, struct parameters, interpolation other than the default and flat, `textureLoad`, texture offsets, and any function or directive that it does not know.

Measured on an Apple M4, Hylo's libraries give no gain over naga's today. Metal takes the same time to compile them, within noise: 67 and 55 ms for one material, 141 and 158 ms for another. The GPU time of a draw is the same, for example 31.3 and 31.6 ms for the heaviest material of the comparison. The source is about 9% longer. The compiler translates statement by statement and does not fold constants or remove dead code yet. Its use so far is that the app's shaders come from a compiler that this project can change.

The vertex stage needs the layout of each pipeline's vertex buffers, because wgpu on Metal reads vertex buffers by hand in the shader. The recording does not keep those layouts yet.

`bun native/shader/wgsl/msl.test.ts` checks the compiler without a GPU. `bun native/shader/wgsl/verify.test.ts` runs the comparison on [three recorded pipelines](testdata/wgsl-capture/) and checks that a changed shader fails it. Both run in `bun run test:shader`.

The native app still precompiles every shader, whichever compiler wrote it. See the [bundler notes](../../packages/bundler/AGENTS.md).
