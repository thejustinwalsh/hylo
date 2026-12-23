# Native research workloads

These stand-alone TypeScript programs exercise arena reuse, scalar replacement, numeric intrinsics, vectorized field streams, integer calls, guarded specialization, parallel chunks and other native lowering mechanisms. Use Node as the reference. Keep timing separate from deterministic checksums and emitted-IR checks.

Read README.md for the commands to regenerate the public research evidence. Only commit reviewed source, measurements and selected code excerpts.

When using Hylo as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision. Open an upstream PR with a regression test for fixes.
