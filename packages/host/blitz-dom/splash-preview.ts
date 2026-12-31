// Shows a splash page with made-up progress, to design it without a build.
import { readTexture, encodePng } from "../webgpu/binding.ts";
import { createHost } from "../webgpu/host.ts";
import { openSplash } from "./splash.ts";

const { html, title, seconds, shot } = JSON.parse(await Bun.stdin.text()) as {
  html: string;
  title: string;
  seconds: number;
  /** Write the frame at this progress to a PNG instead of opening the page in the window. */
  shot?: { file: string; progress: number };
};
const host = createHost({ title, width: 1280, height: 800, offscreen: !!shot, hidden: true });
const gpu = host.globals as typeof host.globals & Record<string, unknown>;
Object.assign(globalThis, {
  GPUTextureUsage: gpu.GPUTextureUsage,
  GPUBufferUsage: gpu.GPUBufferUsage,
});
let saved = false;
const splash = await openSplash(host, {
  html,
  title,
  offscreen: !!shot,
  preview: seconds,
  async onFrame(device, texture, progress) {
    if (!shot || saved || progress < shot.progress) return;
    saved = true;
    const { pixels, width, height, format } = await readTexture(device, texture);
    await Bun.write(shot.file, encodePng(pixels, width, height, { format }));
  },
});
while (!splash.over && host.pump()) {
  if (splash.progress() === 1) splash.ready();
  await splash.tick();
}
console.log(JSON.stringify(await splash.close()));
process.exit(0);
