# Test262 analysis

Read [README.md](README.md). Classify only the supplied paths or reports. Keep policy exclusions, unsupported cases, crashes and incorrect results separate. Use synthetic input for regressions. Keep suite files and generated reports outside the package.

From the checkout root, run `bunx --no-install vitest run packages/test262`.

When you use this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision so readers can verify it.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
