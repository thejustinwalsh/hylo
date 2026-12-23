# Native CLI

The CLI lowers a TypeScript entry to executable JSON, invokes the native compiler and links a binary. Run mode compares its integer result with Node or an explicitly supplied value.

Start in [src/main.ts](src/main.ts) for command dispatch and [src/native.ts](src/native.ts) for options, lowering and compilation. [src/reference.ts](src/reference.ts) runs the exported function in a bounded Node process. The frontend comes from [core](../core/src/p2-executable.ts) and [oracle-strada](../oracle-strada/src/index.ts). The native backend lives under [native](../../native/README.md).

Build mode must never evaluate the input or launch the binary. Preserve diagnostics and reject malformed results and mismatches. The comparison covers safe integer return values, not other side effects. Use trusted, deterministic inputs.

From the repository root, run `bunx --no-install vitest run packages/cli/test/native.test.ts` for frontend cases. Run `bun run test:native-cli` for the native round trip with the documented toolchain. [The squares fixture](examples/squares.ts) is an original Hylo example under the repository license.

When using this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
