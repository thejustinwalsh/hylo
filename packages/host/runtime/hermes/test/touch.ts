// The page of touch-page.ts as an app on a phone. touch-run.ts moves the fingers.
import { openPage } from "../../../blitz-dom/page.ts";
import { provideWgpuInternals } from "../../../webgpu/wgpu-internals.ts";
import { Arena } from "wgpu-bun/src/desc/build.ts";
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from "wgpu-bun/src/desc/pipeline.ts";
import { nativeHtml } from "./native-html.ts" with { type: "macro" };
import { start } from "./touch-page.ts";

const html = nativeHtml();

const page = globalThis as unknown as Record<string, any>;
provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });
const cover = page.testCover === true;
const { run } = openPage({
  stopOnError: true,
  title: "Touch",
  html: cover
    ? html
        .replace("initial-scale=1", "initial-scale=1, viewport-fit=cover")
        .replace("#tap {", "#tap { margin-bottom: env(safe-area-inset-bottom, 7px);")
    : html,
  baseUrl: "file:///app/index.html",
  seconds: 600,
  drawing: () => undefined,
});
start();
// The host shows the page after its canvas has drawn.
const canvas = document.getElementById("screen") as HTMLCanvasElement;
const adapter = (await navigator.gpu.requestAdapter())!;
const device = await adapter.requestDevice();
const context = canvas.getContext("webgpu")!;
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

const area = document.getElementById("hylo-safe-area")!.textContent;
const margin = getComputedStyle(document.getElementById("tap")!).marginBottom;
console.log("PAGE " + JSON.stringify([innerWidth, innerHeight, devicePixelRatio, area, margin]));
console.log(
  "media",
  ...[
    "(pointer: coarse)",
    "(hover: hover)",
    "(orientation: portrait)",
    "(min-width: 600px)",
    "not all and (pointer: fine)",
  ].map((query) => matchMedia(query).matches),
  "touch points",
  navigator.maxTouchPoints,
);
// A long wait between touches ends a case.
let count = 0;
let last = 0;
for (const type of ["pointerdown", "pointermove", "touchend", "touchcancel", "touchmove"])
  addEventListener(type, () => (last = performance.now()));
setInterval(() => {
  if (!last || performance.now() - last < 700) return;
  last = 0;
  console.log(`CASE ${count++} ${JSON.stringify(page.caseLog())}`);
}, 50);
console.log("touch ready");
const { errors } = await run([]);
console.log(errors.length ? "FAILED " + errors.join("\n") : "touch done");
