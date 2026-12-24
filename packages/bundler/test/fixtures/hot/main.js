import { color } from "./color.js";

let now = color;
const boot = Math.random();
const device = await (await navigator.gpu.requestAdapter()).requestDevice();
const context = document.getElementById("game").getContext("webgpu");
context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
function draw() {
  const encoder = device.createCommandEncoder();
  const view = context.getCurrentTexture().createView();
  const attachment = { view, loadOp: "clear", storeOp: "store", clearValue: now };
  encoder.beginRenderPass({ colorAttachments: [attachment] }).end();
  device.queue.submit([encoder.finish()]);
  requestAnimationFrame(draw);
}
draw();
console.log("game", boot, now.join());
import.meta.hot.accept("./color.js", (next) => {
  now = next.color;
  requestAnimationFrame(() => console.log("game", boot, now.join()));
});
