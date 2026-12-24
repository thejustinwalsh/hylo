// Bundles without minifying, and keeps names and JSDoc for the analysis.
//   node bundle.mjs <folder of match-3d with its packages> frame|soundness|game <output.js>
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [folder, what, output] = process.argv.slice(2);
const game = resolve(folder);
const vite = dirname(createRequire(join(game, "package.json")).resolve("vite/package.json"));
const { build } = await import(pathToFileURL(join(vite, "dist/node/index.js")).href);
const three = join(game, "node_modules/three");
const here = fileURLToPath(new URL(".", import.meta.url));
const result = await build({
  configFile: false,
  root: what === "game" ? game : here,
  logLevel: "error",
  esbuild: false,
  resolve: {
    alias: [
      { find: /^three(\/webgpu)?$/, replacement: join(three, "build/three.webgpu.js") },
      { find: /^three\/addons/, replacement: join(three, "examples/jsm") },
    ],
  },
  build: {
    write: false,
    minify: false,
    target: "esnext",
    modulePreload: false,
    rollupOptions: { input: what === "game" ? join(game, "index.html") : join(here, what + ".js") },
  },
});
const { code } = result.output.find((chunk) => chunk.type === "chunk" && chunk.isEntry);
// Hermes has no modules and no top-level await.
const text = `(async function () {
"use strict";
${code}
})().catch((error) => print("page error " + (error && error.message || error)));
`;
writeFileSync(output, text);
console.log(`${what}: ${text.length} characters`);
