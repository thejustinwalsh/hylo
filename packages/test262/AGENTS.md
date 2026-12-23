# Test262 analysis

This package groups external Test262 file paths and recorded Hylo results. It reads paths and JSON without executing suite code. Its groups help locate recurring failures and do not establish a conformance score.

Start in [src/index.ts](src/index.ts) for input validation and report summaries, [src/classifier.ts](src/classifier.ts) for grouping, and [src/cli.ts](src/cli.ts) for command-line input. Read the [README](README.md) for inventory and report formats.

Classify only supplied paths or reports. Keep policy exclusions, unsupported cases, crashes and incorrect results separate. Reject mixed revisions and duplicate report rows. Use synthetic regression inputs and keep suite files and generated reports outside the package.

From the repository root, run `bunx --no-install vitest run packages/test262`.

When using this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
