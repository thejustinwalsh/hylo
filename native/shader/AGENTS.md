# Shader compiler

The [bake CLI](bake.ts) loads trusted material builders from a descriptor. [capture](capture/capture-graph.ts) walks the TSL graph and checks operations against the coverage matrix. [materialize](emit/materialize.ts) expands lazy nodes, [capture-ir](emit/capture-ir.ts) records the graph, and [compose](emit/compose.ts) lowers it to a fragment module. [serialize](m2/serialize.ts) calls the C++ MLIR shim through Bun FFI to produce SPIR-V.

[fanout](fanout.ts) translates available targets. [build-shaders](runtime/build-shaders.ts) writes artifacts and a manifest. [resolver](runtime/resolver.ts) looks up graph keys or source hashes and checks artifact digests on load. Unsupported graphs and stages need the runtime TSL path.

Read the [shader guide](README.md) for toolchain setup and known emitter limits. Build the shim before emission tests. The wrapper requires LLVM 22 with MLIR and Zig 0.15.x on macOS.

```sh
bun run build:shader
bun native/shader/capture/capture-graph.test.ts
bun test native/shader/bake.roundtrip.test.ts
bun run test:shader
```

For lowering changes, add a real TSL graph test under `emit/` and check the emitted module. Test an unsupported graph or stage as well. SPIRV-Cross enables translation checks. Without spirv-val, validation only checks the SPIR-V header and alignment. Offline checks do not compare GPU pixels. The guide records experimental bitcast, index and unbound-parameter limits.

Coverage verifiers can update `coverage/coverage.json`. Use `--dry` when inspecting results, for example `bun native/shader/coverage/verify-coverage.ts --dry` with SPIRV-Cross installed. See [optional tools](../../scripts/optional-tools.md) for validation and translation setup.

When using Hylo as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision. Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
