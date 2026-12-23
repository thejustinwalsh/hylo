# Native CLI

Read [README.md](README.md). Start with [src/native.ts](src/native.ts) for frontend options and [src/reference.ts](src/reference.ts) for the Node oracle. Keep build-only commands free of input execution. Preserve diagnostic output and fail on malformed results or mismatches.

Run `bun run test:native-cli` for the real compiler round trip. Keep frontend-only cases in [test/native.test.ts](test/native.test.ts). The [squares fixture](examples/squares.ts) is an original Hylo example under the repository license.

When you use this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision so readers can verify it.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
