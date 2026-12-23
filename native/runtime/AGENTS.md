# Zig runtime

[hylo_host.zig](src/hylo_host.zig) exports the C ABI linked into LLVM-generated programs. Match exported signatures and value tags with the [LLVM backend](../compiler/src/inkwell_backend.rs).

- [hylo_value.zig](src/hylo_value.zig) defines the NaN-boxed dynamic value representation. Static arena handles use a different representation.
- [hylo_abstract_ops.zig](src/hylo_abstract_ops.zig) implements dynamic coercion and arithmetic. [hylo_dyn_object.zig](src/hylo_dyn_object.zig) handles property access and descriptors. [hylo_dyn_function.zig](src/hylo_dyn_function.zig) owns callable and lexical-environment handles.
- [hylo_string_map.zig](src/hylo_string_map.zig) owns string interning and string-map operations.
- [hylo_arena.zig](src/hylo_arena.zig) owns slabs and reset boundaries. Reset reuses storage after the watermark. Do not retain pointers into reset or freed storage.
- [hylo_parallel.zig](src/hylo_parallel.zig) dispatches chunks to workers. Keep worker arena offsets isolated and check ownership across dispatch and reset.

Run tests through the wrapper from the repository root. Use the changed module’s tests for a local fix and the host test for ABI changes.

```sh
bash scripts/native-toolchain.sh zig test native/runtime/src/hylo_arena.zig
bash scripts/native-toolchain.sh zig test native/runtime/src/hylo_host.zig
bash scripts/native-toolchain.sh cargo test --locked --manifest-path native/Cargo.toml host_abi::tests::drift_lock_manifest_and_zig_host_calls
```

For behavior changes, add a Zig regression. If the CLI can express the case, add a Node comparison to the native CLI tests and run `bun run test:native-cli`.

When using Hylo as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision. Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
