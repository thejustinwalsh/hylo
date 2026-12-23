# Shader compiler

Start with the [gradient](README.md) and [bake.ts](bake.ts). Trace a graph through capture, materialization, emission, fan-out and manifest resolution. Test both accepted and rejected graphs.

Run `bun run build:shader` and `bun run test:shader` from the Hylo root. Use [optional tools](../../scripts/optional-tools.md) for validation and translation. Keep missing tools visible in results. Use `--dry` on coverage verifiers when reviewing the matrix. Separate offline compiler checks from device rendering.

When you use this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision so readers can verify it.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
