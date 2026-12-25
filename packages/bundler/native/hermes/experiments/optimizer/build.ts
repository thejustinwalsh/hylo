// build.ts <folder of match-3d with its packages> <output folder> <game|three> [pass ...]
// Builds the game's page with the passes of the Hylo optimizer that are named, and
// prints how often each one changed something. "all" stands for the default list.
//
// three.js comes from its source files here, in every variant and without passes too.
// Its published three.webgpu.js is one file, so the optimizer's rule for the
// folders of the node graph (nodes and tsl) could not leave them out. With
// HYLO_PUBLISHED=1 it takes that file, as `hylo build --optimize all` does today.
import { createRequire } from "node:module";
import { cpSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defaultOptimizationPasses } from "../../../../../core/src/index.ts";
import { hylo } from "../../../../../plugin-vite/src/index.ts";

const [folder, output, scope, ...names] = process.argv.slice(2) as [string, string, string];
const root = resolve(folder);
const outDir = resolve(output);
const passes = names.includes("all")
  ? defaultOptimizationPasses
  : defaultOptimizationPasses.filter(({ name }) => names.includes(name));
const unknown = names.filter((n) => n !== "all" && !passes.some(({ name }) => name === n));
if (unknown.length)
  throw new Error(
    `No pass ${unknown}. There are: ${defaultOptimizationPasses.map(({ name }) => name).join(" ")}`,
  );
const vite = dirname(createRequire(join(root, "package.json")).resolve("vite/package.json"));
const { build } = await import(pathToFileURL(join(vite, "dist/node/index.js")).href);
const three = join(root, "node_modules/three");
const counts: Record<string, number> = {};
const started = performance.now();
await build({
  configFile: false,
  root,
  base: "./",
  logLevel: "error",
  resolve: {
    alias: process.env.HYLO_PUBLISHED
      ? [{ find: /^three$/, replacement: "three/webgpu" }]
      : [
          { find: /^three(\/webgpu)?$/, replacement: join(three, "src/Three.WebGPU.js") },
          { find: /^three\/tsl$/, replacement: join(three, "src/Three.TSL.js") },
        ],
  },
  build: { outDir, emptyOutDir: true, target: "es2022", modulePreload: false },
  plugins: passes.length
    ? [
        hylo({
          config: { dependencies: scope === "three" ? ["three"] : [] },
          passes,
          onDecisions(_file, decisions) {
            for (const { status, optimization } of decisions)
              if (status === "applied") counts[optimization] = (counts[optimization] ?? 0) + 1;
          },
        }),
      ]
    : [],
});
// The same drawings: their names come from the drawing commands.
cpSync(join(root, "dist/hylo-canvas"), join(outDir, "hylo-canvas"), { recursive: true });
console.log(
  JSON.stringify({ seconds: +((performance.now() - started) / 1000).toFixed(1), counts }),
);
