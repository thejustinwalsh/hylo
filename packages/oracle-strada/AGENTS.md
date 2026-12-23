# TypeScript oracle

This package adapts the TypeScript language service to the core's [TypeOracle](../core/src/oracle.ts) interface. The compiler and bundler plugins use it to parse source, query types and emit JavaScript.

Start in [src/index.ts](src/index.ts) at `createStradaOracle`. It manages per-file service entries and caches TypeScript library snapshots. Keep TypeScript API dependencies behind this boundary. Update the cached entry when the source changes, and preserve original source text in emitted maps.

A type annotation alone cannot prove runtime behavior. Rewrites in core still need guards or a sound fallback.

From the repository root, run `bunx --no-install vitest run packages/oracle-strada` and `bun run typecheck`. [The oracle tests](test/oracle.test.ts) cover typed source, JavaScript and changes to a warm file.

When using this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
