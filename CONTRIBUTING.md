# Contributing

Start from a clean checkout with Bun 1.3.14 and Node 26.9.0. Run `bun run bootstrap`, then `bun run verify`. Run `bun run test:mutation` when changing transform selection, numeric emission or module filtering. Run `bun run test:plugins` for the real Vite, Rollup and Bun builds. Mutation reports stay under `.reports/`.

## Reproduce a behavior change

1. Reduce the input to a shareable example. Run it in Node and record its value, thrown exception and side effects.
2. Add a failing regression. Check the transformed result on Node and the recorded decision. Include an input that breaks a plausible type assumption.
3. Send the smallest fix upstream. Include the affected revision, commands, results and any remaining limitation.

Keep test inputs intact. Include the source and license of fixtures. Leave downloaded tools, generated reports, private source and credentials out of commits. Follow the [research credit guide](ATTRIBUTION.md).

## Optimizer safety checks

An optimized program must behave as the original does. Four commands check that, beyond the unit tests in `verify`.

- `bun run fuzz -- --seed 1 --minutes 10` generates programs, runs each as written and as optimized, and compares the order of every effect. It covers each pass alone, all passes, random subsets and orders, two runs in a row, the fixed point and minified input. A failure prints its seed and a shrunk program. `--seed N --count 1` replays one seed.
- `bun run test:seeded-bugs` plants one bug at a time in a copy of the passes and requires the fuzz to find it. A bug that survives marks a gap in the generator.
- `bun run test:dependencies` runs packages from `node_modules` as published and as optimized, compares every result, and uses coverage to count the rewrites that ran. Add `--fixpoint` to also check the fixed point.
- `bun run test:safety-browser` builds a three.js scene and Match-3D with and without the optimizer. Bombadil drives both builds side by side and compares their state after every action. It needs `bun run setup:quality` and a compatible Chrome.

When you change a pass, add a regression to `packages/core/test/safety-regressions.test.ts`: one input the pass must leave alone, and one it must still rewrite.

## Optional reviews

Run `bun run setup:quality` to install Fallow and Bombadil in a separate tool directory. Run `bun run review` for an advisory complexity report. Run `bun run test:docs` for a bounded browser exploration of the local documentation. Bombadil needs a compatible Chrome installation. These commands are separate from the default checks.

## Scene check

Run `bun run test:three` for a [CPU particle scene](examples/three/README.md) and five three.js math cases. Node supplies the reference. To include Hermes, install CMake and Ninja, run `bun run setup:hermes` and set `HYLO_HERMES="$PWD/vendor/hermes/bin/hermes"` for the check. The build uses a pinned public revision and keeps its license under the ignored vendor directory.
