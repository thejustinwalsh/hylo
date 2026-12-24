// Runs a built Vite page from disk. A native build compiles the page in instead.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readTexture } from "../webgpu/binding.ts";
import { inlinePage } from "./inline-page.ts";
import { openPage } from "./page.ts";
import { Recorder } from "./record.ts";

const args = process.argv.slice(2);
const option = (name: string) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const page = args.find((arg) => !arg.startsWith("--"));
if (!page)
  throw new Error(
    "usage: run.ts <dist/index.html> [--play=script.ts] [--seconds=N] [--record=out.mp4] [--record-pipelines=out.json] [--offscreen]",
  );
const root = dirname(resolve(page));
const recordPath = option("record");
const pipelinePath = option("record-pipelines");
const playPath = option("play");
const { html, scripts, title } = inlinePage(resolve(page));

const run = openPage({
  title,
  html,
  baseUrl: pathToFileURL(resolve(page)).href,
  drawing(key) {
    const file = join(root, "hylo-canvas", key + ".png");
    return existsSync(file) ? readFileSync(file) : undefined;
  },
  offscreen: args.includes("--offscreen"),
  seconds: Number(option("seconds") ?? Infinity),
  play: playPath ? (await import(resolve(playPath))).default : undefined,
  recordPipelines: pipelinePath && resolve(pipelinePath),
  createRecorder: recordPath
    ? (metrics) => new Recorder(recordPath, metrics as never, readTexture)
    : undefined,
});
// Unbundled code can mix `window.x` and bare `x`, so here they are one object.
// A native build resolves both at compile time instead.
Object.assign(globalThis, { window: globalThis, self: globalThis });
for (const script of scripts) await import(script);
const report = await run();
console.log(JSON.stringify(report));
process.exit(report.errors.length ? 1 : 0);
