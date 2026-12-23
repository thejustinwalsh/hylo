# Bun plugin

The Bun adapter runs core transforms in an `onLoad` hook. [src/index.ts](src/index.ts) exports `hyloBun` and `hyloBunPlugin`. It uses [oracle-strada](../oracle-strada/src/index.ts) for TypeScript and forwards decisions to the caller when requested.

Preserve Bun's loader for excluded files, declarations, ignored modules and JSX or TSX. Support both files on disk and `Bun.build` in-memory overrides. Keep pass selection and scope consistent with the Vite adapter.

From the repository root, run `bun run test:bun`. Compare the emitted bundle with the original in Node and check decision sites when changing the hook. [The vector example](../../examples/plugins/optimize-vectors.ts) checks an optimized bundle against its source.

When using this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
