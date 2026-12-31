// Check the page's canvas limits even when its own scripts handle the errors.
import assert from "node:assert/strict";
import "../webgpu/wgpu-source.ts";
import { withBaseStyles } from "./inline-page.ts";
import { joinWindow, openPage } from "./page.ts";
import { quit } from "./quit.ts";

const html = withBaseStyles(
  '<!doctype html><canvas id="first" width="16" height="16"></canvas><canvas id="second"></canvas>',
);
const page = openPage({
  title: "WebGPU limits",
  html,
  baseUrl: import.meta.url,
  drawing: () => undefined,
  offscreen: true,
  seconds: 0,
  stopOnError: true,
});
joinWindow();

const warnings: string[] = [];
const { warn } = console;
console.warn = (message: unknown) => void warnings.push(String(message));
try {
  const report = await page.run([
    async () => {
      const adapter = await navigator.gpu.requestAdapter();
      assert.ok(adapter);
      const device = await adapter.requestDevice();
      const first = document.querySelector<HTMLCanvasElement>("#first")!;
      const second = document.querySelector<HTMLCanvasElement>("#second")!;
      const context = first.getContext("webgpu");
      assert.ok(context);
      context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
      assert.equal(first.getContext("webgpu"), context);
      assert.deepEqual(warnings, [], "a device and a reused canvas are supported");

      // This canvas owns a texture on the very same device, never a window.
      const target = new OffscreenCanvas(3, 2);
      const gpu = target.getContext("webgpu")!;
      assert.equal(target.getContext("webgpu"), gpu);
      assert.equal(target.getContext("2d"), null);
      assert.throws(() => gpu.getCurrentTexture(), { name: "InvalidStateError" });
      for (const format of ["rgba8unorm", "bgra8unorm"] as const) {
        gpu.configure({ device, format, alphaMode: "premultiplied" });
        const previous = gpu.getCurrentTexture();
        assert.equal(gpu.getCurrentTexture(), previous);
        const encoder = device.createCommandEncoder();
        encoder
          .beginRenderPass({
            colorAttachments: [
              {
                view: previous.createView(),
                loadOp: "clear",
                storeOp: "store",
                clearValue: { r: 0.5, g: 0, b: 0.25, a: 0.5 },
              },
            ],
          })
          .end();
        device.queue.submit([encoder.finish()]);
        const snapshot = createImageBitmap(target);
        target.width = 4;
        assert.notEqual(gpu.getCurrentTexture(), previous);
        assert.equal(gpu.getCurrentTexture().width, 4);
        const image = await snapshot;
        assert.equal(image.width, 3);
        const read = new OffscreenCanvas(3, 2).getContext("2d")!;
        read.drawImage(image, 0, 0);
        assert.deepEqual([...read.getImageData(2, 1, 1, 1).data], [255, 0, 128, 128]);
        image.close();
        target.width = 3;
      }
      for (let i = 0; i < 2; i++)
        assert.throws(() => target.transferToImageBitmap(), { name: "NotSupportedError" });
      assert.deepEqual(warnings.splice(0), [
        "Use await createImageBitmap(canvas) to read an offscreen WebGPU texture.",
      ]);
      gpu.unconfigure();
      assert.throws(() => gpu.getCurrentTexture(), { name: "InvalidStateError" });
      assert.deepEqual(warnings, []);
      const adapterAgain = await navigator.gpu.requestAdapter();
      assert.ok(adapterAgain);
      for (let attempt = 0; attempt < 2; attempt++) {
        await assert.rejects(adapterAgain.requestDevice(), {
          message: "The prototype supports one device per window",
        });
        assert.throws(() => second.getContext("webgpu"), {
          message: "The window presents one WebGPU canvas",
        });
      }
      assert.equal(first.getContext("webgpu"), context);
      assert.deepEqual(warnings, [
        "Hylo supports one WebGPU device per window. Reuse the existing device.",
        "Hylo presents one WebGPU canvas per window. Draw to the existing canvas.",
      ]);

      // Texture sources, feature detection and hidden drawings are valid.
      const texture = document.createElement("canvas");
      texture.getContext("2d")!.fillRect(0, 0, 10, 10);
      const probe = document.createElement("canvas");
      probe.getContext("2d")!.beginPath();
      const hidden = document.createElement("canvas");
      hidden.style.display = "none";
      hidden.getContext("2d")!.fillRect(0, 0, 10, 10);
      document.body.append(probe, hidden);
      const draw = () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => {
            const commands = device.createCommandEncoder();
            const pass = commands.beginRenderPass({
              colorAttachments: [
                {
                  view: context.getCurrentTexture().createView(),
                  clearValue: { r: 0, g: 0.75, b: 0.25, a: 1 },
                  loadOp: "clear",
                  storeOp: "store",
                },
              ],
            });
            pass.end();
            device.queue.submit([commands.finish()]);
            resolve();
          }),
        );
      await draw();
      assert.equal(warnings.length, 2);

      // A canvas can be drawn while detached, then inserted with its parent.
      const panel = document.createElement("div");
      panel.style.cssText = "position: absolute; left: 0; top: 0";
      panel.append(texture);
      document.body.append(panel);
      await draw();
    },
  ]);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(warnings.slice(2), [
    "Hylo bakes Canvas 2D for textures only. Use SVG, an image or WebGPU for visible drawings.",
  ]);
} finally {
  console.warn = warn;
}
console.log(
  "Offscreen WebGPU snapshots, resize, canvas limits and visible Canvas 2D warnings passed.",
);
quit(0);
