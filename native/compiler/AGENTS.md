# Rust and LLVM compiler

Start at [main.rs](src/main.rs) for CLI modes. [frontend_program.rs](src/frontend_program.rs) parses and validates the TypeScript frontend export, then lowers it to [codegen_ir.rs](src/codegen_ir.rs). [value_lane.rs](src/value_lane.rs) checks numeric, handle and dynamic-value boundaries before [inkwell_backend.rs](src/inkwell_backend.rs) emits LLVM IR, an object and the link step to Zig.

When adding an operation, trace its frontend representation, IR validation, lane inference and LLVM emission together. Keep numeric paths unboxed where the lane permits it. Test branch joins and loop-carried assignments when changing lane inference. Inspect the affected function’s LLVM body and compare executable results with Node for semantic changes.

Run focused tests from the repository root through the toolchain wrapper.

```sh
bash scripts/native-toolchain.sh cargo test --locked --manifest-path native/Cargo.toml value_lane::tests
bash scripts/native-toolchain.sh cargo test --locked --manifest-path native/Cargo.toml host_abi::tests::drift_lock_manifest_and_zig_host_calls
```

The ABI drift test runs [host-calls.zig](testdata/host-calls.zig) and compares its rows with the host manifest. Run the full Cargo suite for code generation changes and `bun run test:native-cli` for frontend-to-executable changes. A passing integer result checks only that case. The [native guide](../README.md#known-wrong-results-and-crashes) lists known semantic failures.

When using Hylo as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision. Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
