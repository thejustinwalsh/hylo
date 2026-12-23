# Optimizer example

`fold.ts` passes a TypeScript constant expression to the core transform with the simplification pass enabled. It prints the emitted JavaScript and each optimization decision.

From the repository root, run `bun examples/optimizer/fold.ts` after bootstrapping. Check for `export const answer = 42;` and `constant-fold applied`. The core transform needs an explicit pass to fold the expression.

When this work informs code or claims, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the material and link the exact revision.
