# Benchmarks

[Vector arithmetic](workloads/simd-vec4f/README.md) compares scratch elision with measured Node and interpreter-only GC results. [Scratch object reuse](workloads/hoist-reuse/README.md) measures the effect of one reused object across 131,072 iterations.

[Native research](workloads/native-research/README.md) compares native and Node timings and checks the integer results across compiler features and worker counts. [Shader research](workloads/shader-research/README.md) records fragment binary sizes, emitted operations and adapter behavior.

The [benchmark page](../docs/benchmarks.html) brings these measurements together with the matching source, recorded results and methods.

## Synthetic benchmarks

Ten TypeScript kernels check arithmetic, arrays, recursion, object creation and JSON processing. The [Node runner](check-synthetic.ts) compares each output with a fixed result. It keeps the input sizes intact and discards the elapsed time.

## Run the checks

From a Hylo checkout with Node 26.9.0, run the following command. No package installation is needed.

```sh
node benchmarks/check-synthetic.ts
```

Each kernel runs once in its own Node process. The runner checks the file list, output label and complete result line, including every printed decimal digit. A mismatch or failed process exits nonzero. The array kernels each allocate ten million entries. These results establish the Node reference only. They measure no speedup.

## Source map

The kernels come from the [Perry benchmark suite at 1d46ef6](https://github.com/PerryTS/perry/tree/1d46ef63d309158576d7b16e6a0bec3da0e54bff/benchmarks/suite). The [MIT notice](synthetic/LICENSE) accompanies the ports.

| Hylo input                                              | Perry source              | Result checked                                        |
| ------------------------------------------------------- | ------------------------- | ----------------------------------------------------- |
| [accumulate](synthetic/accumulate.ts)                   | 13_factorial.ts           | Sum of the indices modulo 1,000                       |
| [array_read](synthetic/array_read.ts)                   | 04_array_read.ts          | Sum of ten million array values                       |
| [array_write](synthetic/array_write.ts)                 | 03_array_write.ts         | Final array element                                   |
| [fibonacci](synthetic/fibonacci.ts)                     | 05_fibonacci.ts           | Recursive Fibonacci at 40                             |
| [json_roundtrip](synthetic/json_roundtrip.ts)           | bench_json_roundtrip.ts   | Item counts and serialized lengths over 50 iterations |
| [loop_data_dependent](synthetic/loop_data_dependent.ts) | 17_loop_data_dependent.ts | Recurrence over 64 seeded values                      |
| [loop_overhead](synthetic/loop_overhead.ts)             | 02_loop_overhead.ts       | Increment count                                       |
| [math_intensive](synthetic/math_intensive.ts)           | 06_math_intensive.ts      | Floating-point reciprocal sum                         |
| [nested_loops](synthetic/nested_loops.ts)               | 10_nested_loops.ts        | Pairwise sum over 3,000 entries                       |
| [object_create](synthetic/object_create.ts)             | 07_object_create.ts       | Sum of the coordinates of one million points          |

The object creation port constructs each point with a typed factory. Perry uses a class constructor. The same coordinates contribute to the checksum. The JSON input retains Perry’s literal `3.14159` because replacing it with `Math.PI` changes the serialized data.

Run `node --test benchmarks/check-synthetic.test.ts` to exercise the kernels and verify rejection of malformed output and wrong checksums. The [reference observations](synthetic/reference.json) record the ten checked lines and four malformed-input checks. Regenerate them with `node scripts/research/synthetic-evidence.mjs > benchmarks/synthetic/reference.json`.
