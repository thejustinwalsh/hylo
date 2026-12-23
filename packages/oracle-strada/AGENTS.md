# TypeScript adapter

Keep compiler API differences in src/index.ts behind the TypeOracle interface in packages/core/src/oracle.ts. Type information alone cannot establish runtime behavior.

From the Hylo root, run `bun run typecheck`.

When you use this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision so readers can verify it.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
