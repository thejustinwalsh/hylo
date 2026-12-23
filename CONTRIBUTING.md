# Contributing

Start from a clean checkout with Bun 1.3.14 and Node 26.9.0. Run `bun run bootstrap`, then `bun run verify`. Run `bun run test:mutation` when changing transform selection, numeric emission or module filtering. Run `bun run test:plugins` for the real Vite, Rollup and Bun builds. Mutation reports stay under `.reports/`.

## Reproduce a behavior change

1. Reduce the input to a shareable example. Run it in Node and record its value, thrown exception and side effects.
2. Add a failing regression. Check the transformed result on Node and the recorded decision. Include an input that breaks a plausible type assumption.
3. Send the smallest fix upstream. Include the affected revision, commands, results and any remaining limitation.

Keep test inputs intact. Include the source and license of fixtures. Leave downloaded tools, generated reports, private source and credentials out of commits. Follow the [research credit guide](ATTRIBUTION.md).

## Optional reviews

Run `bun run setup:quality` to install Fallow and Bombadil in a separate tool directory. Run `bun run review` for an advisory complexity report. Run `bun run test:docs` for a bounded browser exploration of the local documentation. Bombadil needs a compatible Chrome installation. These commands are separate from the default checks.
