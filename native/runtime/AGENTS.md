# Zig runtime

Start at [hylo_host.zig](src/hylo_host.zig) for exported calls. Match value tags and function signatures with the [LLVM backend](../compiler/src/inkwell_backend.rs). Check arena ownership across calls and worker boundaries. Exercise any changed module with its own regression.

From the Hylo root, run `bash scripts/native-toolchain.sh zig test native/runtime/src/hylo_host.zig`.

When you use this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision so readers can verify it.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
