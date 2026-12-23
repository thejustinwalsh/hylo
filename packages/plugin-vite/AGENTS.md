# Vite and Rollup plugin

The adapter runs core transforms before Vite or Rollup bundles supported modules. [src/index.ts](src/index.ts) exports `hylo`, which uses [oracle-strada](../oracle-strada/src/index.ts) and returns code and a source map.

Leave JSX, TSX, declarations, asset queries and excluded modules to the host. Preserve the full host ID for callbacks while passing the source filename to the compiler. Keep source maps accurate through plugin composition and align pass selection with the Bun adapter.

From the repository root, run `bun run test:plugins`. [The adapter tests](test/adapter.test.ts) build real bundles, trace a source position and check module selection.

When using this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
