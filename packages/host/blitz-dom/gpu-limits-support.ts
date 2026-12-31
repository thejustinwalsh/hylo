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
console.log("WebGPU limits and visible Canvas 2D drawings warn once per page.");
quit(0);
