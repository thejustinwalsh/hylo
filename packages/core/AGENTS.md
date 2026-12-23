# Optimizer and native frontend

Start at src/transform.ts for JS passes and src/p2-executable.ts for native lowering. Preserve decision records. Test the guard and its fallback against Node.

From the Hylo root, run `bun run test packages/core`.

When you use this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision so readers can verify it.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
