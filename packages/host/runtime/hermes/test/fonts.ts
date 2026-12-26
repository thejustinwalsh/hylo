// Characters that the page's fonts lack, as an app on a phone. They must come from the system's
// other fonts. It prints how long a layout takes, also with a character that no font has.
import { openPage } from "../../../blitz-dom/page.ts";
import { provideWgpuInternals } from "../../../webgpu/wgpu-internals.ts";
import { Arena } from "wgpu-bun/src/desc/build.ts";
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from "wgpu-bun/src/desc/pipeline.ts";

const page = globalThis as unknown as Record<string, any>;
provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });
const lines = [
  "⟳ Restart ⤓",
  "◀ ▶ ▼ ▲ ■ ● ★ ✓ ✕",
  "→ ⇄ ∑ √ ∞ ♥ ♫ ⌘ ☰ ⚙",
  "日本語 한국어 العربية हिन्दी",
  "😀 🎮 🇯🇵 🇧🇷",
  "none: \u{10ffff}",
];
const { run } = openPage({
  stopOnError: true,
  title: "Fonts",
  html: `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#203040">
<style>
body { margin: 0; background: #405060; font: 26px sans-serif; color: #fff; }
#screen { position: fixed; left: 0; top: 0; width: 100%; height: 100%; }
#lines { position: absolute; left: 20px; right: 20px; top: 40px; line-height: 48px; }
</style></head><body><canvas id="screen"></canvas><div id="lines">
${lines.map((line) => `<div>${line}</div>`).join("")}<div id="time"></div></div></body></html>`,
  baseUrl: "file:///app/index.html",
  seconds: 600,
  drawing: () => undefined,
});
const { document } = page;

const canvas = document.getElementById("screen");
const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
const context = canvas.getContext("webgpu");
context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
const draw = () => {
  const encoder = device.createCommandEncoder();
  const view = context.getCurrentTexture().createView();
  const clearValue = { r: 0.1, g: 0.2, b: 0.4, a: 1 };
  encoder
    .beginRenderPass({
      colorAttachments: [{ view, clearValue, loadOp: "clear", storeOp: "store" }],
    })
    .end();
  device.queue.submit([encoder.finish()]);
  requestAnimationFrame(draw);
};
canvas.width = innerWidth * devicePixelRatio;
canvas.height = innerHeight * devicePixelRatio;
requestAnimationFrame(draw);

/** The milliseconds of a layout in which only this text changes. */
const layout = (text: string) => {
  const line = document.getElementById("time");
  const times = Array.from({ length: 21 }, (_, i) => {
    const from = performance.now();
    line.textContent = text + i;
    line.getBoundingClientRect();
    return performance.now() - from;
  });
  const first = times[0]!;
  return { first, median: times.sort((a, b) => a - b)[10]! };
};
setTimeout(() => {
  for (const text of ["Score ", "⟳ ", "\u{10ffff} "])
    console.log(`LAYOUT ${text.codePointAt(0)!.toString(16)} ${JSON.stringify(layout(text))}`);
  document.getElementById("time").textContent = "";
  console.log("fonts ready");
}, 500);
await run([]);
