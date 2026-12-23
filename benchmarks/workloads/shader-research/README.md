# Shader optimization experiments

The [evidence script](../../../scripts/research/shader-evidence.ts) builds actual three.js TSL graphs and emits fragment SPIR-V through the MLIR shader compiler. It validates eligible examples with spirv-val, translates to GLSL with SPIRV-Cross, and records binary sizes and emitted code. It also exercises the precompiled module adapter using a recording backend and measures manifest file reuse. The recording backend does not execute GPU code.

With the [shader toolchain](../../../native/shader/README.md), spirv-val and SPIRV-Cross available on PATH, run:

```sh
bun run bootstrap
bun run build:shader
bash scripts/native-toolchain.sh bun scripts/research/shader-evidence.ts
cp .reports/shader-research/reference.json benchmarks/workloads/shader-research/reference.json
bun run docs:build
```

Generated shaders remain under .reports/shader-research. Keep shader validation, emitted operation counts, eligibility decisions and GPU performance measurements separate. The materialization experiment uses the lower-level emitter while the bake gate covers only eligible material graphs.
