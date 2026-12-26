// The pages of blitz-dom/probe-pages.ts as an app on a phone. All are in one process, so the last
// line of a run that stops names the page that ended it. probe.sh starts it.
import { create, globals } from "../../../webgpu/binding.ts";
import { platform } from "../../../webgpu/host-paths.ts";
import type { NativeTexture } from "../../../webgpu/types/wgpu-bun";
import { DomDocument } from "../../../blitz-dom/dom.ts";
import { probePages } from "../../../blitz-dom/probe-pages.ts";
import { sharedGpu } from "../../../blitz-dom/shared-gpu.ts";
import { native } from "../native.ts";

const read = (path: string) => {
  const bytes = native.readFile(path);
  return bytes && new Uint8Array(bytes);
};
// Roboto is a variable font since Android 12.
const roboto = read("/system/fonts/Roboto-Regular.ttf");
const pages = probePages({
  plain: read(native.files() + "probe.ttf")!,
  variable: roboto && [roboto, "Hgamb"],
});
const device = await (
  await create(["backend=" + platform.backend]).requestAdapter()
)?.requestDevice();
if (!device || !sharedGpu()) throw new Error("There is no device that Blitz can paint on");
const { RENDER_ATTACHMENT, COPY_SRC, TEXTURE_BINDING } = globals.GPUTextureUsage;
let lost = false;
void (device as unknown as GPUDevice).lost.then(() => (lost = true));
const limit = device.limits.maxTextureDimension2D;
const wanted = native.env("HYLO_PROBE") ?? "";
let painted = 0;
let left = 0;
for (const [name, { html, width = 400, height = 300 }] of pages) {
  if (!name.includes(wanted)) continue;
  if (Math.max(width, height) > limit) {
    left++;
    continue;
  }
  console.log(`PAGE ${name}`);
  const start = performance.now();
  const dom = new DomDocument(`<!doctype html><body style="background:#fff">${html()}`, {
    pixelWidth: width,
    pixelHeight: height,
    scale: 1,
  });
  dom.share(device);
  const texture = (device as unknown as GPUDevice).createTexture({
    size: [width, height],
    format: "rgba8unorm",
    usage: RENDER_ATTACHMENT | COPY_SRC | TEXTURE_BINDING,
  }) as unknown as NativeTexture;
  for (let i = 0; i < 4; i++) {
    if (dom.paint(i * 16)) dom.layer(0, texture);
    await new Promise((done) => setTimeout(done, 4));
  }
  // A lost device is known only after this.
  await (device as unknown as GPUDevice).queue.onSubmittedWorkDone();
  if (lost) throw new Error("The GPU device is lost");
  dom.close();
  (texture as unknown as GPUTexture).destroy();
  painted++;
  const time = performance.now() - start;
  if (time > 2000) console.log(`SLOW ${name} ${Math.round(time)} ms`);
}
console.log(`probe done: ${painted} pages, ${left} larger than this device allows`);
