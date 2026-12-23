# Vector arithmetic

Graphics programs commonly create short-lived vectors to express arithmetic. This TypeScript workload performs component-wise vector addition, scaling and weighted accumulation with explicit f32 rounding. The inner loop evaluates 4,096 groups of vectors, repeated across 64 outer iterations. Hylo's scratch-elision pass replaces the four local vector records with scalar variables.

Run a measured comparison from the bootstrapped checkout.

```sh
node scripts/research/vector-benchmark.mjs
```

The two configurations use the same TypeScript input and oracle. The only additional pass in the optimized configuration is scratch elision. Each process warms the kernel with 20 calls, then records 12 samples of eight executions each. The runner starts a separate process for each variant and alternates execution order across six pairs. It compares the result of every execution with the fixed Node result, 459736.60932793096.

The [recorded measurements](reference.json) contain two complete runs of this procedure on an Apple M4 and Node v26.9.0. The pooled median is 2.03 ms for the original JavaScript and 1.37 ms after scratch elision, a 33% reduction. Each variant contributes 144 samples over 12 separate processes. Compilation and startup are outside the interval. Repeated runs on another machine may differ. The source constructs 1,048,576 short-lived vector objects per execution, and the optimized source constructs none in the loop.

The harness uses JavaScript output in both cases. See the [native compiler](../../../native/README.md) for the separate native target.
