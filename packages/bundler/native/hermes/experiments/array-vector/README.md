# Guarded numeric loops under Static Hermes

This experiment runs two restricted JavaScript loop shapes through Static Hermes AOT and calls C kernels built by Clang with and without LLVM loop vectorization. It uses the [Hylo benchmark runner](../runner.cpp) and the stamped Hermes source and arm64 macOS kit at [`7f3a13b8`](https://github.com/meta/hermes/tree/7f3a13b8c3437cf65285f60464002834027706fa).

## Reproduce

Use an Apple Silicon Mac with Xcode's Clang and `llvm-objdump`, Node 26, Python 3, a bootstrapped Hylo checkout and a matching macOS Static Hermes kit. Copy the experiment to a temporary directory before running the benchmark.

```sh
export HYLO_ROOT="$(git rev-parse --show-toplevel)"
work=$(mktemp -d)
cp -R "$HYLO_ROOT/packages/bundler/native/hermes/experiments/array-vector/." "$work"
cd "$work"
export HERMES=/absolute/path/to/the/stamped/hermes/kit
export HYLO_VECTOR_TYPESCRIPT="$HYLO_ROOT/node_modules/typescript/lib/typescript.js"
bash build.sh
HYLO_FRAMES=0 ./probe
HYLO_FRAMES=0 ./probe-fast
node check-lowering.mjs
bash measure.sh | tee summary.txt
```

`build.sh` writes only in its containing directory. It verifies the kit's source and build stamp before using private VM headers. It emits `app.c`, both native executables, LLVM IR, ARM64 disassembly and optimization remarks. `probe` uses ordinary AOT JS and `probe-fast` also enables Hylo's existing indexed access and other host fast paths. `audit.mjs` accepts JS/TS source directories or files and distinguishes exact shapes from looser indexed-assignment candidates.

## Scope and semantics

The front end recognizes two straight, count-up, single-output loops. It retains the original JS and targets captured scratch intrinsics in the generated test app. A production pass would require per-function opt-in and private compiler/runtime entry points. No public global is needed in a shipping VM.

- **Float32 compare and select.** The input and destination need exact attached internal `Float32Array` storage. The numeric cutoff must round-trip exactly through Float32 and both selected values must be finite and within Float32 range. Comparing a Float32 input to that cutoff in Float32 preserves the original JS ordered comparison, including `NaN`, infinities and signed zeros in the input. Narrowing the two output values once preserves the store rounding.
- **Float64 affine map.** The C loop computes `input[i] * scale + add[i]` using separate operations. Each 64-element tile computes values and reduces an exception flag in one vectorizable loop. A tile containing NaN is left untouched and the original JS resumes from the last completed element. This preserves the engine's stored NaN bits and avoids replaying any earlier write when the destination is also an input.
- The guards accept independently addressed spans and exact in-place access. They decline partial overlap with the output, detached or external buffers, invalid counts and input coercions before writing. Read-only inputs may overlap each other. Clang may select scalar code for an in-place mask through its own alias check. No runtime calls, allocation or JS callbacks occur while native code holds backing-store pointers.

The smoke tests check 148 byte comparisons per executable, including offset views, exact in-place use, partial overlap fallback, NaN payloads, signed zero, short and detached arrays, Float32 cutoffs where premature rounding changes a result, and a Float64 expression where contraction changes the answer. The source classifier rejects ten incompatible inputs. Arithmetic uses `-fno-fast-math -ffp-contract=off`.

## Result

Apple clang 21 at `-O3` vectorized both kernels. The Float32 loop uses ordered `fcmgt.4s` and `bsl.16b`. The Float64 loop emits separate `fmul.2d` and `fadd.2d` and vectorizes the NaN flag reduction. The scalar control compiles the same functions with `-fno-vectorize -fno-slp-vectorize`.

The table reports median CPU nanoseconds per invocation with the Hylo fast paths enabled. Four local processes ran in plain/fast/fast/plain order. Six order-balanced rounds per process measured the same array inputs at each size, with a byte comparison after each sample. See `summary.txt` for ranges and paired ratios.

| Kernel         | Elements | Original JS | Guarded scalar C | Guarded vector C |
| -------------- | -------: | ----------: | ---------------: | ---------------: |
| Float32 select |       16 |       124.7 |             42.9 |             38.4 |
| Float32 select |    1,024 |     6,955.0 |            458.2 |             97.9 |
| Float32 select |    8,192 |    63,551.2 |          3,646.3 |            635.6 |
| Float64 affine |       16 |       182.6 |             51.6 |             46.8 |
| Float64 affine |    1,024 |     9,492.1 |            696.5 |            414.4 |
| Float64 affine |    8,192 |    80,213.0 |          6,028.8 |          3,713.7 |

Loop-level lowering saves JS property dispatch independently of vectorization. At 1,024 elements the vector body yielded paired 4.97× and 1.67× gains over the same guarded scalar path. The 16-element measurements overlap. These cache-warm synthetic loops don't establish a frame-rate improvement or a cutoff for every workload. Production still needs explicit intermediate precision, alias and view proofs, guard fallback verification, representative workloads selected by profiling, and equivalent engine checks on the shipped targets.
