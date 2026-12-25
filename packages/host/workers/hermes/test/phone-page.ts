// A page with workers as an app on a phone. It draws all the time, so that its frame times
// show whether a worker holds up the page. Three threads are busy at first, then the built
// page of phone.sh loads its files, and a worker goes on counting. It prints STATE each second.
import { openPage } from "../../../blitz-dom/page.ts";
import { native } from "../../../runtime/hermes/native.ts";
import { provideWgpuInternals } from "../../../webgpu/wgpu-internals.ts";
import { Arena } from "wgpu-bun/src/desc/build.ts";
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from "wgpu-bun/src/desc/pipeline.ts";
import { installWorkers } from "../../worker.ts";
import { moduleOf } from "./worker-table.ts";

provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });
const href = `file://${native.files()}index.html`;
const { run } = openPage({
  title: "Workers",
  html: `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; color: #fff; font: 15px sans-serif; }
#screen { position: fixed; left: 0; top: 0; width: 100%; height: 100%; }
#log { position: absolute; left: 16px; right: 16px; top: 24px; }</style></head>
<body><canvas id="screen"></canvas><div id="log"></div></body></html>`,
  baseUrl: href,
  seconds: 600,
  drawing: () => undefined,
});
installWorkers({ href, base: href, module: (path) => (path.endsWith("/ticks.js") ? "ticks" : moduleOf(path, href)) });

const { document } = globalThis as unknown as { document: any };
const show = (text: string) => {
  const line = document.createElement("div");
  line.textContent = text;
  document.getElementById("log").append(line);
};
let frames = 0;
let ticks = 0;
let last = 0;
let times: number[] = [];
/** The frames since the last call: how many, the median, and the longest, in ms. */
const measure = (name: string) => {
  const sorted = times.sort((a, b) => a - b);
  const text = `${name}: ${sorted.length} frames, ${sorted[sorted.length >> 1]?.toFixed(1)} ms, longest ${sorted.at(-1)?.toFixed(1)} ms`;
  times = [];
  console.log(text);
  show(text);
};
const canvas = document.getElementById("screen");
const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
const context = canvas.getContext("webgpu");
context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() });
const draw = (now: number) => {
  if (last) times.push(now - last);
  last = now;
  frames++;
  const encoder = device.createCommandEncoder();
  const clearValue = { r: 0.1, g: 0.2, b: 0.4 + 0.2 * Math.sin(now / 500), a: 1 };
  const view = context.getCurrentTexture().createView();
  encoder.beginRenderPass({ colorAttachments: [{ view, clearValue, loadOp: "clear", storeOp: "store" }] }).end();
  device.queue.submit([encoder.finish()]);
  requestAnimationFrame(draw);
};
requestAnimationFrame(draw);

const pause = (ms: number) => new Promise((next) => setTimeout(next, ms));
const start = () => new Worker("ticks.js", { type: "module" });
const busy = (worker: Worker, ms: number) =>
  new Promise<void>((done) => {
    worker.onmessage = ({ data }) => data.busy && done();
    worker.postMessage(ms);
  });
setInterval(() => console.log("STATE", JSON.stringify({ frames, ticks })), 1000);
async function test() {
  await pause(1500);
  times = [];
  await pause(2000);
  measure("no worker");
  const workers = [start(), start(), start()];
  await Promise.all(workers.map((worker) => busy(worker, 2000)));
  measure("three busy workers");
  for (const worker of workers) worker.terminate();
  const { log } = console;
  await new Promise<void>((done) => {
    console.log = (...values) => {
      log(...values);
      if (/^(worker|ms):/.test(values[0]) && values[0] !== "worker: end") show(values.join(" "));
      if (values[0] === "worker: end") done();
    };
    void import("built-page");
  });
  console.log = log;
  measure("three.js's loaders");
  const counter = start();
  counter.onmessage = ({ data }) => (ticks = data.ticks);
  console.log("workers ready");
}
void test().catch((error) => console.log("FAILED", error));
await run([]);
