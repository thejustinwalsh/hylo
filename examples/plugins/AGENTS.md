# Bundler examples

`build.ts` uses the Bun plugin to fold a constant in an in-memory module and prints the bundle and decision. `optimize-vectors.ts` builds the vector workload with scratch elision and compares its result with Node running the source.

From the repository root, run `bun examples/plugins/build.ts` or `bun examples/plugins/optimize-vectors.ts` after bootstrapping. Run `bun run test:plugins` for the Vite, Rollup and Bun adapter tests. Keep pass selection explicit and check both decisions and output.

When this work informs code or claims, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the material and link the exact revision. Send fixes upstream with a regression test.
