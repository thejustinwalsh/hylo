// page.ts <game folder> <out> : vite build of the page with the published three; HYLO_MINIFY=0 keeps names; PASSES=a,b names passes; POST=file is a script (code)=>code on the final chunk
import { createRequire } from "node:module";
import { cpSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const [folder, output] = process.argv.slice(2) as [string, string];
const root = resolve(folder), outDir = resolve(output);
const vite = dirname(createRequire(join(root, "package.json")).resolve("vite/package.json"));
const { build } = await import(pathToFileURL(join(vite, "dist/node/index.js")).href);
const plugins: any[] = [];
const counts: Record<string, number> = {};
if (process.env.PASSES) {
  const core = await import("../../packages/core/src/index.ts");
  const { hylo } = await import("../../packages/plugin-vite/src/index.ts");
  const all = { ...Object.fromEntries(core.defaultOptimizationPasses.map((p) => [p.name, p])), ...Object.fromEntries(((core as any).threePasses ?? []).map((p: any) => [p.name, p])) };
  const passes = process.env.PASSES.split(",").map((n) => { if (!all[n]) throw new Error("no pass " + n); return all[n]; });
  plugins.push(hylo({ config: { dependencies: ["three"] }, passes, onDecisions(_f: string, ds: any[]) { for (const d of ds) { const k = d.optimization + " " + d.status; counts[k] = (counts[k] ?? 0) + 1; } } } as any));
}
if (process.env.POST) {
  const { default: post } = await import(pathToFileURL(resolve(process.env.POST)).href);
  plugins.push({ name: "post", renderChunk: (code: string) => ({ code: post(code), map: null }) });
}
const t = performance.now();
await build({ configFile: false, root, base: "./", logLevel: "error",
  resolve: { alias: process.env.THREE ? [{ find: /^three(\/webgpu)?$/, replacement: resolve(process.env.THREE, "three.webgpu.js") }, { find: /^three\/tsl$/, replacement: resolve(process.env.THREE, "three.tsl.js") }] : [{ find: /^three$/, replacement: "three/webgpu" }] },
  build: { outDir, emptyOutDir: true, target: "es2022", modulePreload: false, minify: process.env.HYLO_MINIFY !== "0" ? undefined : false }, plugins });
if (existsSync(join(root, "dist/hylo-canvas"))) cpSync(join(root, "dist/hylo-canvas"), join(outDir, "hylo-canvas"), { recursive: true });
console.log(JSON.stringify({ seconds: +((performance.now() - t) / 1000).toFixed(1), counts }));
