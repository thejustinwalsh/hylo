# Scratch object reuse

A loop calculates the squared magnitude of 131,072 points. The original code constructs a temporary point object and passes it to a helper on every iteration. Hylo's hoist-reuse pass allocates one reusable object outside the loop because the helper only reads its fields and does not retain it.

From the bootstrapped Hylo checkout, run:

```sh
node scripts/research/reuse-gc-benchmark.mjs
```

The [recorded GC results](gc-reference.json) use Apple M4, Node 26.9.0 and `--jitless` for both variants. The runner alternates three independent process pairs, warms each process twice, then records eight executions with the exact numeric reference. Median collection count over eight executions fell from 105 to 49 (53% fewer collections). Median total observed GC pause time fell from 4.99 ms to 2.43 ms. Median execution time per run fell from 9.03 ms to 7.19 ms. These measurements use Node's GC PerformanceObserver entries during the timed interval.
