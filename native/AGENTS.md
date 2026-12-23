# Native compiler and runtime

The TypeScript frontend in [packages/core](../packages/core/src/p2-executable.ts) exports executable IR. The [CLI](../packages/cli/README.md) passes it to the Rust compiler, which emits an LLVM object and links it with the Zig runtime. [compiler](compiler/AGENTS.md) owns lowering and code generation. [runtime](runtime/AGENTS.md) owns the C ABI implementation. [shader](shader/AGENTS.md) is a separate TSL-to-SPIR-V compiler.

Read [README.md](README.md) for toolchain setup and known wrong results. Run Cargo and Zig through `bash scripts/native-toolchain.sh` from the repository root. The wrapper checks LLVM 22 and Zig 0.15.x and sets the toolchain paths.

For changes to code generation or linking, run the arithmetic fixture and the TypeScript CLI round trip.

```sh
bash scripts/native-toolchain.sh cargo run --locked --manifest-path native/Cargo.toml \
  --bin hylo-p2 -- compile-run native/compiler/testdata/native-exec/arithmetic.v0.json .reports/native-example
bun run test:native-cli
```

For ABI changes, run the Rust and Zig suites.

```sh
bash scripts/native-toolchain.sh cargo test --locked --manifest-path native/Cargo.toml
bash scripts/native-toolchain.sh zig test native/runtime/src/hylo_host.zig
```

Keep the compiler and runtime source tree together when linking. Host manifests, traces and closed graphs are validator fixtures, not application coverage measurements. Compare new executable cases with Node. The native guide records wrong results and crashes, and strict ES2025 support is incomplete.

When using Hylo as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision. Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
