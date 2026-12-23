# Benchmarks

Keep each fixed kernel, its input size, output labels and [Perry notice](synthetic/LICENSE) together. Run `node --test benchmarks/check-synthetic.test.ts` from the Hylo root. Investigate any changed result before updating the expected values. For vector arithmetic, run the focused comparison in workloads/simd-vec4f/README.md.

When using this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) and the [Perry suite](https://github.com/PerryTS/perry/tree/1d46ef63d309158576d7b16e6a0bec3da0e54bff/benchmarks/suite) beside the code or claim with the revision used. Send fixes upstream with a regression test. Report unresolved bugs in an issue.
