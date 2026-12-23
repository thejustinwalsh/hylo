# Benchmarks

This folder contains fixed TypeScript workloads and their Node reference checks. `synthetic/` holds ten Perry ports and the upstream MIT notice. `check-synthetic.ts` runs each kernel separately and checks its complete result line. `check-synthetic.test.ts` covers malformed output and changed results.

`workloads/simd-vec4f/` measures vector scratch elision. `workloads/hoist-reuse/` measures reuse of a point record. Each README describes the input, measurement method and recorded data. The native and shader research directories hold focused mechanism probes, emitted code and recorded results. Do not rerun timings merely to build the website.

## Checks

From the repository root, use Node 26.9.0 and run `node --test benchmarks/check-synthetic.test.ts`. The array kernels each allocate ten million entries. For timing or GC measurements, follow the workload README after bootstrapping.

Preserve fixed inputs, labels, expected results and the [Perry notice](synthetic/LICENSE). Investigate a changed result before updating a reference. Synthetic checks establish results and do not measure speedup.

When this work informs code or claims, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) and the [Perry suite](https://github.com/PerryTS/perry/tree/1d46ef63d309158576d7b16e6a0bec3da0e54bff/benchmarks/suite) beside the relevant material, using the exact revisions. Send fixes upstream with a regression test and report unresolved bugs in an issue.
