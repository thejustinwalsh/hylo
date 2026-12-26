---
"@hylo/core": patch
---

> Branch: fix/wrapped-optimizer-references
> PR: https://github.com/thejustinwalsh/hylo/pull/30

### f7f44ea20d6c118c3a126a0c617a96c8f42367c1
fix: preserve wrapped property references
Files: packages/core/src/analysis/evidence.ts, packages/core/src/analysis/references.ts, packages/core/src/passes/scratch-elision.ts, packages/core/test/safety-regressions.test.ts
Stats: 4 files changed, 120 insertions(+), 35 deletions(-)
