// Text fields, a check box and a form as an app on a phone, for fields.sh. It prints the
// page's events, what the fields hold, and where they are.
import { openPage } from "../../../blitz-dom/page.ts";
import { provideWgpuInternals } from "../../../webgpu/wgpu-internals.ts";
import { Arena } from "wgpu-bun/src/desc/build.ts";
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from "wgpu-bun/src/desc/pipeline.ts";

const page = globalThis as unknown as Record<string, any>;
provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });
const { run } = openPage({
  stopOnError: true,
  title: "Fields",
  html: `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#203040">
<style>
body { margin: 0; background: #405060; font: 18px sans-serif; color: #fff; }
#screen { position: fixed; left: 0; top: 0; width: 100%; height: 100%; }
form { position: absolute; left: 20px; right: 20px; top: 40px; bottom: 60px; }
input, textarea, button { position: absolute; left: 0; width: 260px; height: 40px; box-sizing: border-box;
  font: 18px sans-serif; border: 2px solid #8ab; background: #fff; color: #000; }
:focus { border-color: #f80; }
button:active { background: #f80; }
#name { top: 0; } #mail { top: 60px; } #age { top: 120px; }
#label { position: absolute; top: 180px; left: 40px; line-height: 40px; }
#box { top: 190px; width: 20px; height: 20px; }
#go { top: 240px; }
#notes { bottom: 0; height: 60px; }
</style></head><body><canvas id="screen"></canvas><form id="form">
<input id="name" placeholder="Name" value="one two"><input id="mail" type="email"><input id="age" type="number">
<input id="box" type="checkbox"><label id="label" for="box">Agree</label><button id="go">Go</button>
<textarea id="notes"></textarea></form></body></html>`,
  baseUrl: "file:///app/index.html",
  seconds: 600,
  drawing: () => undefined,
});
const { document } = page;
const types =
  "pointerdown touchstart touchend pointerup mousedown mouseup click dblclick keydown keyup beforeinput input change focusin focusout submit";
for (const type of types.split(" "))
  document.addEventListener(type, (event: any) => {
    const more = /^key/.test(type) ? event.key : (event.data ?? "");
    console.log(`event: ${type} ${event.target.id || event.target.localName} ${more}`.trim());
    if (type === "submit") event.preventDefault();
  });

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

const names = ["name", "mail", "age", "label", "box", "go", "notes"];
let before = "";
setInterval(() => {
  const places = names.map((name) => {
    const { x, y, width, height } = document.getElementById(name).getBoundingClientRect();
    return [name, [Math.round(x + Math.min(width, 260) / 2), Math.round(y + height / 2)]];
  });
  const values = ["name", "mail", "age", "notes"].map((id) => document.getElementById(id).value);
  const state = JSON.stringify({
    page: [innerWidth, innerHeight, devicePixelRatio],
    places: Object.fromEntries(places),
    active: document.activeElement.id,
    selected: [document.activeElement.selectionStart, document.activeElement.selectionEnd],
    checked: document.getElementById("box").checked,
    values,
  });
  if (state !== before) console.log("STATE " + (before = state));
}, 100);
console.log("fields ready");
await run([]);
