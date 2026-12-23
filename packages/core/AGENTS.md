# Compiler core

The core lowers TypeScript and JavaScript through a supplied type oracle, runs selected passes and emits JavaScript with source maps and decision records. It also exports executable and shader facts for the native tools.

Start in [src/index.ts](src/index.ts) for the public API and [src/transform.ts](src/transform.ts) for the pipeline. Passes live in [src/passes](src/passes). [src/p2-executable.ts](src/p2-executable.ts) exports the executable subset used by the native CLI. The Vite and Bun adapters call the same transform API. [oracle-strada](../oracle-strada/src/index.ts) supplies TypeScript checker access.

Preserve observable behavior and decision sites. Test a guarded rewrite and its fallback against Node, including inputs that invalidate the type assumption. Keep the core transform's identity default distinct from the host adapters' default optimization passes.

From the repository root, run `bunx --no-install vitest run packages/core`. Add a regression beside the affected pass or lowering test.

When using this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
