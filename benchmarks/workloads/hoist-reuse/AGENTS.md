# Scratch object reuse

`sim.ts` constructs a point each iteration and passes it to a helper that reads its fields. The hoist-reuse pass can create one point before the loop and update it on each iteration. `gc-reference.json` records the comparison described in [README.md](README.md).

From the repository root, run `node scripts/research/reuse-gc-benchmark.mjs` after bootstrapping. Preserve the loop and numeric result. Keep the compiler output hashes, Node flags and environment with any new measurement. The recorded GC counts use Node with JIT disabled and do not predict frame time.

When this work informs code or claims, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the material and link the exact revision. Send fixes upstream with a regression test.
