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

The matrix lists 631 exports in three.js 0.184.0, including 387 marked verified and 244 blocked. An export can pass on one input shape. The isolated probes try several shapes and may print diagnostics for rejected candidates. No device rendering or pixel comparison runs in this suite.

Vertex and compute requests, unknown node classes and unverified operations stay on the runtime path. Derivatives remain unsupported. The experimental [index lowering](emit/lower-index.ts) loses the difference between instance and vertex scope. Graph-only baking uses the graph key because it has no renderer-generated source.

The emitter has experimental paths that forward bitcast inputs without reinterpreting bits and substitute a zero vector for an unbound parameter. Inspect the generated code before use.
