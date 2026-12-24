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

`hylo build` records the WGSL modules and pipelines that a game creates. `bun native/shader/inventory.ts <folder>` lists them and names what stops the emitter for each. Match-3D creates 49 modules and 33 pipelines, and the emitter can compile none of them. The game uses the built-in three.js materials, and three.js generates one module for a whole material. 47 of the modules read a uniform struct with several members, 21 are vertex shaders, and others need control flow, integers, more varyings or derivatives.

The native app still precompiles all of them, from the Metal source that its own naga generates. See the [bundler notes](../../packages/bundler/AGENTS.md).
