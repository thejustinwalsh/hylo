# Four-component vector workload

`sim.ts` adds and scales four-component vectors with explicit f32 rounding. `reference.json` records timing samples and `gc-reference.json` records separate GC measurements. [README.md](README.md) explains the two methods.

From the repository root, run `node scripts/research/vector-benchmark.mjs` for timing or `node scripts/research/vector-gc-benchmark.mjs` for GC observations after bootstrapping. Preserve input sizes, rounding, arithmetic and the checked result across variants. Investigate drift before updating references. Source-level object constructions do not measure heap allocations.

When this work informs code or claims, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the material and link the exact revision. Send fixes upstream with a regression test.
