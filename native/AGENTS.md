# Native compiler and runtime

Read [README.md](README.md) and run `bash scripts/native-toolchain.sh` from the checkout root. Run every Cargo and Zig command through the wrapper. Reproduce the arithmetic example after code generation or link changes. Use the Rust and Zig test commands in the guide for ABI changes.

Keep the CLI and runtime source tree together. Treat the synthetic host and coverage fixtures as validator inputs. Record measured behavior separately.

When you use this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision so readers can verify it.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
