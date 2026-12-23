# three.js scene check

`sim.ts` advances the seeded particle simulation. `scene.mjs` builds a CPU-side points scene, and `math.mjs` checks five groups of three.js math results against `math.golden.json`. `verify.ts` compares the Node reference with Vite and Bun bundles, each with Hylo off and on.

Follow [README.md](README.md) from the repository root or run `bun run test:three`. Keep the Node reference and fixed inputs intact. Check both plugin builds and the scratch-elision decisions. Report the Hermes skip when `HYLO_HERMES` is unset. The check compares values and bounds, not rendered pixels or frame time.

Keep installed assets, engines and bundles out of Git. When this work informs code or claims, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the material and link the exact revision. Send fixes upstream with a regression test and report unresolved bugs in an issue.
