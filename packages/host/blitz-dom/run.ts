// Runs a built Vite page from disk. A native build compiles the page in instead.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { encodePng, readTexture } from "../webgpu/binding.ts";
import { inlinePage } from "./inline-page.ts";
import { openPage } from "./page.ts";
import { quit } from "./quit.ts";
import "../webgpu/wgpu-source.ts";
import { Recorder } from "./record.ts";

const args = process.argv.slice(2);
const option = (name: string) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const page = args.find((arg) => !arg.startsWith("--"));
if (!page)
  throw new Error(
    "usage: run.ts <dist/index.html> [--play=script.ts] [--seconds=N] [--record=out.mp4] [--shot=last-frame.png] [--record-pipelines=out.json] [--offscreen]",
  );
const root = dirname(resolve(page));
const recordPath = option("record");
const shotPath = option("shot");
/** Writes the last frame of the run. */
function lastFrame(path: string): Pick<Recorder, "capture" | "settle" | "finish"> {
  let frame: ReturnType<typeof readTexture> | undefined;
  return {
    capture: (device, texture) => void (frame = readTexture(device, texture)),
    settle: async () => void (await frame),
    async finish() {
      if (!frame) return;
      const { pixels, width, height, format } = await frame;
      await Bun.write(path, encodePng(pixels, width, height, { format }));
    },
  };
}
const pipelinePath = option("record-pipelines");
const playPath = option("play");
const { html, scripts, title } = inlinePage(resolve(page));

const { run } = openPage({
  title,
  html,
  baseUrl: pathToFileURL(resolve(page)).href,
  drawing(name) {
    const file = join(root, "hylo-canvas", name);
    return existsSync(file) ? readFileSync(file) : undefined;
  },
  offscreen: args.includes("--offscreen"),
  stopOnError: true,
  seconds: Number(option("seconds") ?? Infinity),
  play: playPath ? (await import(resolve(playPath))).default : undefined,
  recordPipelines: pipelinePath && resolve(pipelinePath),
  createRecorder: recordPath
    ? (metrics) => new Recorder(recordPath, metrics as never, readTexture)
    : shotPath
      ? () => lastFrame(shotPath) as Recorder
      : undefined,
});
// Unbundled code can mix `window.x` and bare `x`, so here they are one object.
// A native build resolves both at compile time instead.
Object.assign(globalThis, {
  window: globalThis,
  self: globalThis,
  parent: globalThis,
  top: globalThis,
  frames: globalThis,
});
for (const script of scripts) await import(script);
const report = await run();
console.log(JSON.stringify(report));
quit(report.errors.length ? 1 : 0);
