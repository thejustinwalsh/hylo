# Native optimization experiments

The native compiler lowers these TypeScript workloads through the same frontend and LLVM backend as the CLI. [reference.json](reference.json) records integer checksum parity with Node, selected emitted LLVM excerpts, and five timing samples for each of the three timed workloads. Each timed Node trial warms up the entry before measuring repeated calls. The native measurement includes process startup divided by the repeat count and excludes compilation. Native compilation disables diagnostic counters for timing. The LLVM IR excerpts use default diagnostic-enabled emission.

The RNG example exercises the explicit [xoshiro256++](https://prng.di.unimi.it/xoshiro256plusplus.c) intrinsic (algorithm by David Blackman and Sebastiano Vigna, 2019) and its JavaScript reference helper. The stream example measures contiguous numeric field updates. The arena example exercises a temporary array whose lifetime is one iteration. Other probes examine emitted instruction shape; the parallel probe checks Node parity under one, two and four worker configurations.

From the repository root, with the [native toolchain](../../../native/README.md) installed:

```sh
bun run bootstrap
bash scripts/native-toolchain.sh cargo build --locked --manifest-path native/Cargo.toml
bash scripts/native-toolchain.sh bun scripts/research/native-evidence.ts
bash scripts/native-toolchain.sh node scripts/research/collect-native-evidence.mjs
bun run docs:build
```

The executable and full intermediate representations remain under .reports/native-research. The collector extracts selected real lines for the website. Retain the sample distribution when updating the reference. For interactive workloads, measure allocation counts and latency distributions alongside checksums.
