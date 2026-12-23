# Optional quality tools

This separate workspace pins Fallow and Bombadil in `package.json` and `bun.lock`. `map.spec.ts` checks the generated documentation for a heading, one visible example, a quickstart and valid local anchor links.

From the repository root, run `bun run setup:quality` to install the tools. Run `bun run review` for an advisory complexity report or `bun run test:docs` for the bounded headless browser check. The browser check needs a compatible Chrome installation and reads the local generated docs.

Keep browser properties local and bounded. Do not commit traces or executables. When this work informs code or claims, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the material and link the exact revision.
