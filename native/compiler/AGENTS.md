# Rust and LLVM

Start at [main.rs](src/main.rs) for a CLI mode. Check [value_lane.rs](src/value_lane.rs) before emission. Preserve numeric paths without boxed operations and inspect the LLVM body of the affected function. For ABI changes, check the manifest against Zig with the [host call probe](testdata/host-calls.zig).

From the Hylo root, run `bash scripts/native-toolchain.sh cargo test --locked --manifest-path native/Cargo.toml`.

When you use this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision so readers can verify it.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
