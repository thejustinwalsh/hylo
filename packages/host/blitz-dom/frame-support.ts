// Verify the actual composite, including writes after getCurrentTexture().
import assert from "node:assert/strict";
import "../webgpu/wgpu-source.ts";
import { readTexture } from "../webgpu/binding.ts";
import { withBaseStyles } from "./inline-page.ts";
import { joinWindow, openPage } from "./page.ts";
import { quit } from "./quit.ts";
import type { Recorder } from "./record.ts";

const html = withBaseStyles(`<!doctype html><style>
html, body { margin: 0 }
canvas { position: absolute; inset: 0; width: 100vw; height: 100vh }
div { position: absolute; left: 0; width: 16px; height: 32px; background: white }
#pulse { top: 0 }
#marker { top: 48px }
#echo { top: 96px }
</style><canvas width="640" height="480"></canvas>
<div id="pulse"></div><div id="marker"></div><div id="echo"></div>`);

let frame = -1;
let samples = 0;
let done: () => void;
let picture: ReturnType<typeof readTexture>;
const recorder: Pick<Recorder, "capture" | "settle" | "finish"> = {
  capture: (device, texture) => void (picture = readTexture(device, texture)),
  async settle() {
    const { pixels, width } = await picture;
    // White bars over a green canvas. Red and blue agree on either texture format.
    const pixel = (y: number) =>
      pixels[4 * (Math.round(y * devicePixelRatio) * width + Math.round(32 * devicePixelRatio))];
    assert.equal(pixel(16), frame % 2 ? 255 : 0, "write before acquisition");
    const expected = frame % 4 < 2 ? 255 : 0;
    assert.equal(pixel(64), expected, "write after acquisition");
    assert.equal(pixel(112), expected, "observer write before presentation");
    if (++samples === 8) done();
  },
  async finish() {},
};
const page = openPage({
  title: "Presentation order",
  html,
  baseUrl: import.meta.url,
  drawing: () => undefined,
  offscreen: true,
  stopOnError: true,
  // Finish after eight readbacks, including on software adapters. The suite's
  // child-process timeout bounds a stalled renderer.
  play: () =>
    new Promise<void>((resolve) => {
      done = resolve;
    }),
  createRecorder: () => recorder as Recorder,
});
joinWindow();
const report = await page.run([
  async () => {
    const adapter = await navigator.gpu.requestAdapter();
    assert.ok(adapter);
    const device = await adapter.requestDevice();
    const context = document.querySelector("canvas")!.getContext("webgpu")!;
    context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
    const pulse = document.getElementById("pulse")!;
    const marker = document.getElementById("marker")!;
    const echo = document.getElementById("echo")!;
    let drawing = false;
    const observer = new ResizeObserver((entries) => {
      assert.ok(!drawing, "acquiring a texture must never deliver observers");
      echo.style.width = entries[0]!.contentRect.width + "px";
    });
    observer.observe(marker);
    const draw = () => {
      frame++;
      drawing = true;
      pulse.style.width = frame % 2 ? "72px" : "16px";
      const view = context.getCurrentTexture().createView();
      // Every other frame can reuse the early recording without any changes.
      if (frame % 2 === 0) marker.style.width = frame % 4 === 0 ? "72px" : "16px";
      const commands = device.createCommandEncoder();
      const pass = commands.beginRenderPass({
        colorAttachments: [
          { view, clearValue: { r: 0, g: 1, b: 0, a: 1 }, loadOp: "clear", storeOp: "store" },
        ],
      });
      pass.end();
      device.queue.submit([commands.finish()]);
      drawing = false;
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  },
]);
assert.deepEqual(report.errors, []);
assert.ok(samples >= 8);
assert.ok(report.overlap && report.overlap.recorded > report.overlap.replaced);
assert.ok(report.overlap.replaced > 0);
console.log("Shared WebGPU frames repaint late changes and reuse unchanged recordings.");
quit(0);
