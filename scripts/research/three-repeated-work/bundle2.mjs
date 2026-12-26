// bundle2.mjs <entry.src.js> <out.js> : like lower/bundle.mjs; PASSES names passes run by the Hylo plugin per module (via bun), POST a chunk edit
import { createRequire } from "node:module"; import { writeFileSync } from "node:fs"; import { dirname, join, resolve } from "node:path"; import { pathToFileURL } from "node:url";
const [entry, output] = process.argv.slice(2); const R = resolve(import.meta.dirname, ".."), W = resolve(R, ".."), game = join(R, "match-3d");
const vite = dirname(createRequire(join(game, "package.json")).resolve("vite/package.json")); const { build } = await import(pathToFileURL(join(vite, "dist/node/index.js")).href);
const three = join(game, "node_modules/three"), plugins = [], counts = {}; const t = performance.now();
if (process.env.PASSES) {
  const core = await import(W + "/packages/core/src/index.ts"); const { hylo } = await import(W + "/packages/plugin-vite/src/index.ts");
  const all = Object.fromEntries(Object.values(core).filter((p) => p && typeof p === "object" && p.transformer).concat(core.defaultOptimizationPasses).map((p) => [p.name, p]));
  plugins.push(hylo({ config: { dependencies: ["three"] }, strategy: process.env.STRATEGY, passes: process.env.PASSES.split(",").map((n) => all[n] ?? (() => { throw Error("no pass " + n + " in " + Object.keys(all)) })()), onDecisions(_f, ds) { for (const d of ds) { const k = d.optimization + " " + d.status + (process.env.WHY && d.status === "skipped" ? ": " + d.reason : ""); counts[k] = (counts[k] ?? 0) + 1; } } }));
}
const r = await build({ configFile: false, root: import.meta.dirname, logLevel: "error", esbuild: false, plugins,
  resolve: { alias: [{ find: "GPU", replacement: W + "/packages/bundler/native/hermes/experiments/lower/gpu.js" }, { find: "./gpu.js", replacement: W + "/packages/bundler/native/hermes/experiments/lower/gpu.js" }, { find: /^three(\/webgpu)?$/, replacement: process.env.THREE ? resolve(process.env.THREE, "three.webgpu.js") : join(three, "build/three.webgpu.js") }, { find: /^three\/addons/, replacement: join(three, "examples/jsm") }] },
  build: { write: false, minify: false, target: "esnext", modulePreload: false, rollupOptions: { input: resolve(entry) } } });
let { code } = r.output.find((c) => c.type === "chunk" && c.isEntry);
writeFileSync(output, `(async function () {\n"use strict";\n${code}\n})().catch((error) => print("page error " + (error && error.message || error)));\n`);
console.log(`${output}: ${code.length} characters, ${((performance.now() - t) / 1000).toFixed(1)} s`, JSON.stringify(counts, null, 1));
