# Vector arithmetic

Graphics programs commonly create short-lived vectors to express arithmetic. This TypeScript workload performs component-wise vector addition, scaling and weighted accumulation with explicit f32 rounding. The inner loop evaluates 4,096 groups of vectors, repeated across 64 outer iterations. Hylo's scratch-elision pass replaces the four local vector records with scalar variables.

Run a measured comparison from the bootstrapped checkout.

```sh
node scripts/research/vector-benchmark.mjs
```

The two configurations use the same TypeScript input and oracle. The only additional pass in the optimized configuration is scratch elision. Each process warms the kernel with 20 calls, then records 12 samples of eight executions each. The runner starts a separate process for each variant and alternates execution order across six pairs. It compares the result of every execution with the fixed Node result, 459736.60932793096.

The [recorded measurements](reference.json) contain two complete runs of this procedure on an Apple M4 and Node v26.9.0. The pooled median is 2.03 ms for the original JavaScript and 1.37 ms after scratch elision, a 33% reduction. Each variant contributes 144 samples over 12 separate processes. Compilation and startup are outside the interval. Repeated runs on another machine may differ. The source constructs 1,048,576 short-lived vector objects per execution, and the optimized source constructs none in the loop.

The harness uses JavaScript output in both cases. See the [native compiler](../../../native/README.md) for the separate native target.

## Garbage collection with JIT disabled

Run the same workload on Node with JIT disabled in both variants.

```sh
node scripts/research/vector-gc-benchmark.mjs
```

The [GC measurements](gc-reference.json) record three independent processes for each variant. Every process warms up twice, then runs eight verified executions of the same kernel. A Node PerformanceObserver collects GC events whose start times fall inside the timed interval. The median process recorded 1,732 collections for the original and 1,171 for the optimized program, a 32% reduction. Median total observed pause time fell from 44.35 ms to 33.67 ms. Both used Node 26.9.0 with `--jitless` on Apple M4. The count covers all GC events in the measurement interval. The source-level object-construction count is independent of garbage-collector implementation.
