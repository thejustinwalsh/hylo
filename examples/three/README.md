# three.js scene check

A seeded galaxy of 20,000 particles advances 140 steps. The sample builds a three.js `Points` scene from the resulting coordinates and checks the center of its bounding box. It runs on the CPU without a browser or renderer.

## Run the check

From a Hylo checkout with Bun 1.3.14 and Node 26.9.0, run the following commands.

```sh
bun run bootstrap
bun install --cwd examples/three --frozen-lockfile --ignore-scripts
bun run examples/three/verify.ts
```

Set `HYLO_HERMES` to a local Hermes CLI executable to run the same bundles there. The runner reports a skip when the variable is unset. Hermes can warn about missing browser globals in unused paths of the three.js bundle.

## What it checks

| Source                 | Check                                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| [Simulation](sim.ts)   | The coordinate sum rounded to three decimals is `-1434.254`.                                                                      |
| [Scene](scene.mjs)     | The position buffer holds 20,000 points. The bounding box center rounded to six decimals is `[0.030288, 0.011329, -0.018351]`.    |
| [Math cases](math.mjs) | Vectors, matrices, quaternions, bounds and color utilities match the [expected values](math.golden.json) at six decimals.         |
| [Runner](verify.ts)    | Node executes the original source. Vite and Bun each build with Hylo off and on. All four bundles must reproduce the Node result. |

Each optimized build must record scratch elision for the `dx`, `dy` and `dz` fields and pass both scalar replacement and reflective observation checks. The comparison covers the reported values. It measures neither pixels nor frame time.

The sample installs [three.js](https://github.com/mrdoob/three.js) 0.184.0 from npm. Its MIT notice is in `node_modules/three/LICENSE`. No library source, example assets, browser or engine is vendored. Bundles are temporary.
