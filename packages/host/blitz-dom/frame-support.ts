// Verify the actual composite, including writes after getCurrentTexture().
import assert from "node:assert/strict";
import "../webgpu/wgpu-source.ts";
import { readTexture } from "../webgpu/binding.ts";
import { DomDocument } from "./dom.ts";
import { withBaseStyles } from "./inline-page.ts";
import { joinWindow, openPage } from "./page.ts";
import { quit } from "./quit.ts";
import type { Recorder } from "./record.ts";
import { updateSplash } from "./splash.ts";

// The loading bar reads the CSS variable on the root. Check its actual width
// at two points so neither a missing variable nor a stale style can pass.
{
  const doc = new DomDocument(
    '<style>body { margin: 0 } div { height: 4px; width: calc(var(--progress) * 100%) }</style><div></div>',
    { pixelWidth: 320, pixelHeight: 240, scale: 1 },
  );
  const bar = doc.querySelector("div")!;
  updateSplash(doc, "Game", 0.25, false);
  doc.paint(0);
  assert.equal(bar.getBoundingClientRect().width, 80);
  updateSplash(doc, "Game", 0.75, false);
  doc.paint(16);
  assert.equal(bar.getBoundingClientRect().width, 240);
  doc.close();
}

// A HUD can go many frames without controls before a menu appears. Check both
// insertion paths and updates to controls that have already been found.
{
  const doc = new DomDocument("<!doctype html><main></main>", {
    pixelWidth: 320,
    pixelHeight: 240,
    scale: 1,
  });
  const menu = doc.querySelector("main")!;
  doc.paint(0);
  menu.textContent = "42";
  doc.paint(16);
  menu.innerHTML = '<meter min="0" max="10" low="3" high="7" value="8"></meter>';
  doc.paint(32);
  const meter = menu.querySelector("meter")!;
  assert.equal(meter.getAttribute("hylo-level"), "2");
  meter.setAttribute("value", "5");
  doc.paint(48);
  assert.equal(meter.getAttribute("hylo-level"), null);
  const row = doc.createElement("div");
  row.innerHTML = "<select><option>A</option><option>B</option></select>";
  meter.remove();
  doc.paint(64);
  menu.append(row);
  doc.paint(80);
  const [a, b] = row.querySelectorAll("option");
  assert.ok(a!.hasAttribute("hylo-shown"));
  b!.setAttribute("selected", "");
  doc.paint(96);
  assert.ok(!a!.hasAttribute("hylo-shown") && b!.hasAttribute("hylo-shown"));
  doc.close();
}

const html = withBaseStyles(`<!doctype html><style>
html, body { margin: 0; background: black }
canvas { position: absolute; inset: 0; width: 100vw; height: 100vh }
div { position: absolute; left: 0; width: 16px; height: 32px; background: white }
#pulse { top: 0 }
#marker { top: 48px }
#echo { top: 96px }
</style><canvas width="640" height="480"></canvas>
<div id="pulse"></div><div id="marker"></div><div id="echo"></div>`);

let frame = -1;
let samples = 0;
const inset = () => samples >= 2 && samples < 6;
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
    const y = Math.round(144 * devicePixelRatio);
    const x = Math.round(32 * devicePixelRatio);
    assert.equal(pixels[4 * (y * width + x) + 1], inset() ? 0 : 255, "canvas viewport");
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
    const canvas = document.querySelector("canvas")!;
    const context = canvas.getContext("webgpu")!;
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
      // The canvas sometimes leaves the HUD outside its viewport. The HUD
      // must still draw across the whole window after the canvas and before capture.
      if (samples === 2 || samples === 6) canvas.style.left = inset() ? "96px" : "0";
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
