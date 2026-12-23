# Native compiler and runtime

`hylo-p2` lowers executable JSON to LLVM IR, emits a native object and uses Zig to link it with the runtime. This optional toolchain can run from a checkout without Bun or JavaScript dependencies.

## Quickstart

Use a C toolchain, Rust with Cargo, LLVM 22 and Zig 0.15.x. The following example was tested on macOS arm64 with Rust 1.97.1, LLVM 22.1.8 and Zig 0.15.2. The [wrapper](../scripts/native-toolchain.sh) looks for Homebrew tools. For other installations set `HYLO_LLVM_PREFIX` and `HYLO_ZIG_PREFIX` to the directories containing `bin/llvm-config` and `bin/zig`.

From the checkout root, compile and run [the arithmetic fixture](compiler/testdata/native-exec/arithmetic.v0.json).

```sh
bash scripts/native-toolchain.sh cargo run --locked --manifest-path native/Cargo.toml \
  --bin hylo-p2 -- compile-run native/compiler/testdata/native-exec/arithmetic.v0.json \
  .reports/native-example
```

The final line should read `native-exec schema=hylo.native-exec.v0 fixture=arithmetic result=47 expected=47` for `2 + 5 * 10 - 5`.

## Source map

- [CLI](compiler/src/main.rs) selects the input schema and execution mode.
- [Frontend bridge](compiler/src/frontend_program.rs) converts executable JSON from the TypeScript frontend into [native IR](compiler/src/codegen_ir.rs).
- [Value lanes](compiler/src/value_lane.rs) check that dynamic values cross explicit boundaries before numeric and handle operations.
- [LLVM backend](compiler/src/inkwell_backend.rs) emits functions, vector operations, guards and calls into the runtime.
- [Zig runtime](runtime/src/hylo_host.zig) exports the tagged value, object, string, arena and parallel worker operations.

## Tests

```sh
bash scripts/native-toolchain.sh cargo test --locked --manifest-path native/Cargo.toml
bash scripts/native-toolchain.sh zig test native/runtime/src/hylo_host.zig
```

The Rust suite compares the [host manifest](compiler/testdata/host-abi.v0.json) with a [probe](compiler/testdata/host-calls.zig) compiled against the Zig declarations. The module graphs and synthetic WebGL surface, trace and target presets are schema examples. Their counts say nothing about application coverage.

## Limits and dependencies

Use trusted inputs. Execution modes run generated code on the host. The CLI accepts JSON and requires the runtime sources at their build-time location. Rebuild after moving the checkout. Strict ES2025 support is incomplete.

[Cargo.lock](Cargo.lock) pins the public crates. Inkwell and its internal macros use Apache-2.0. The `unicode-ident` dependency carries Unicode-3.0 alongside the choice of MIT or Apache-2.0. External tools and crates retain their own licenses. This directory ships source and test data only.

## Known wrong results and crashes

Keep a Node reference when trying real applications. In a captured-string conversion probe, native code returned −1 where Node returned 1. A length read after a nullish string selection crashed instead of returning 5. A shadowed local alias call and a raw null local were refused. The arithmetic example does not exercise those paths. No default check establishes complete ES2025 support.
