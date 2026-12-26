// Runs pages with a WebGPU canvas in Chrome and in the native host. Compares the pictures
// of the window and what the pages log.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openChrome } from "./chrome.mjs";

const start = `
const canvas = document.querySelector("canvas");
const device = await (await navigator.gpu.requestAdapter()).requestDevice();
const context = canvas.getContext("webgpu");
const format = navigator.gpu.getPreferredCanvasFormat();
context.configure({ device, format });
const module = device.createShaderModule({ code: \`
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let odd = (u32(at.x / 5.0) + u32(at.y / 5.0)) % 2u == 1u;
  return select(vec4f(1.0, 0.5, 0.0, 1.0), vec4f(0.0, 0.7, 0.4, 1.0), odd);
}\` });
const pipeline = device.createRenderPipeline({
  layout: "auto", vertex: { module }, fragment: { module, targets: [{ format }] },
});
const draw = () => {
  const encoder = device.createCommandEncoder();
  const view = context.getCurrentTexture().createView();
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }] });
  pass.setPipeline(pipeline);
  pass.draw(3);
  pass.end();
  device.queue.submit([encoder.finish()]);
  requestAnimationFrame(draw);
};
draw();
`;
/** [name, the canvas's style or null for no stylesheet, its attributes, a script] */
const cases = [
  ["a small canvas in a box", "left:100px;top:60px;width:400px;height:200px"],
  ["over the whole window, pixelated", "inset:0;width:100%;height:100%;image-rendering:pixelated"],
  ["contain, with a border and padding", "left:100px;top:60px;width:400px;height:300px;object-fit:contain;border:10px solid red;padding:5px 20px"],
  ["contain, with a background of its own", "left:100px;top:60px;width:400px;height:300px;object-fit:contain;background:linear-gradient(90deg,blue,white);padding:10px"],
  ["contain, over the whole window", "inset:0;width:100%;height:100%;object-fit:contain;background:#208040", 'width="300" height="300"'],
  ["cover, partly outside the window", "left:-100px;top:60px;width:400px;height:300px;object-fit:cover;image-rendering:pixelated"],
  ["none, at a corner", "left:100px;top:60px;width:400px;height:300px;object-fit:none;object-position:100% 0"],
  ["the size of its attributes", "left:100px;top:60px", 'width="320" height="80"'],
  ["no size at all", "left:100px;top:60px", ""],
  ["a size from a script", "left:100px;top:60px", "", "canvas.width = 200; canvas.height = 100; console.log(canvas.outerHTML, canvas.clientWidth);"],
  ["a box that changes", "left:100px;top:60px;width:400px;height:200px", undefined, "setTimeout(() => { canvas.style.width = '200px'; canvas.style.left = '700px'; }, 400);"],
  ["a box over the whole window that shrinks", "inset:0;width:100%;height:100%", 'width="2560" height="1600"', "setTimeout(() => { canvas.style.width = canvas.style.height = '50%'; }, 400);"],
  ["moved to another element", "left:100px;top:60px;width:400px;height:200px", undefined, `
const box = document.createElement("main");
document.body.append(box);
setTimeout(() => box.append(canvas), 300);`],
  ["removed for a while", "left:100px;top:60px;width:400px;height:200px", undefined, `
const box = document.createElement("main");
box.append(canvas);
document.body.append(box);
setTimeout(() => box.remove(), 200);
setTimeout(() => document.body.append(box), 400);`],
  // As games fit a picture of a fixed size to the window.
  ["scaled to the window", "left:0;top:0;transform:scale(2);transform-origin:0 0", 'width="640" height="400"'],
  ["scaled from its middle", "left:300px;top:200px;transform:scale(1.5) translate(20px,10px);image-rendering:pixelated", 'width="320" height="160"'],
  ["contain, scaled", "left:100px;top:60px;width:300px;height:300px;object-fit:contain;border:10px solid red;background:#208040;transform:scale(1.5);transform-origin:0 0"],
  ["in a scaled element", "left:20px;top:10px", 'width="200" height="100"', `
const box = document.createElement("div");
box.style.cssText = "position:absolute;left:100px;top:50px;width:300px;height:200px;background:#208040;transform:scale(2);transform-origin:0 0";
canvas.replaceWith(box);
box.append(canvas);`],
  ["a script that waits for frames", "left:100px;top:60px", undefined, `
for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
canvas.style.width = "300px";
console.log("after five frames");
await new Promise(() => {});`],
  ["a dialog without a stylesheet", null, 'style="position:absolute;left:0;top:0" width="40" height="20"', `
const dialog = document.createElement("dialog");
dialog.textContent = "x";
document.body.append(dialog);
dialog.showModal();
const box = dialog.getBoundingClientRect();
console.log(getComputedStyle(dialog).position, Math.round(box.left + box.width / 2), document.elementFromPoint(20, 20).localName);
dialog.close();`],
  ["errors of the device", "left:0;top:0", undefined, `
const seen = [];
device.addEventListener("uncapturederror", (event) => {
  seen.push([event.type, event.target === device, event.error instanceof GPUValidationError]);
  event.preventDefault();
});
const handler = () => seen.push("handler");
device.onuncapturederror = handler;
const wait = () => new Promise((resolve) => setTimeout(resolve, 50));
setTimeout(async () => {
  device.createBuffer({ size: 16, usage: 0x10000 });
  await wait();
  device.createTexture({ size: [1, 1], format: "rgba8unorm", usage: 0x40 });
  await wait();
  device.pushErrorScope("validation");
  device.createBuffer({ size: 16, usage: 0x10000 });
  const scoped = await device.popErrorScope();
  console.log(JSON.stringify([seen, scoped !== null, device.onuncapturederror === handler]));
}, 200);`],
];

const only = process.argv[2];
const folder = mkdtempSync(join(tmpdir(), "hylo-canvas-"));
const server = createServer((request, response) => {
  const name = request.url.slice(1);
  response.setHeader("content-type", name.endsWith(".js") ? "text/javascript" : "text/html");
  try {
    response.end(readFileSync(join(folder, name)));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await openChrome("compare canvases");
const settings = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 };
const page = await browser.newPage(settings);
let logged = [];
page.on("console", (message) => message.type() === "log" && logged.push(message.text()));
const compare = await browser.newPage();

/** The share of pixels that differ clearly. */
const difference = (a, b) =>
  compare.evaluate(
    async (files) => {
      const [a, b] = await Promise.all(
        files.map(async (file) => {
          const image = await createImageBitmap(await (await fetch("data:image/png;base64," + file)).blob());
          const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height);
        }),
      );
      if (a.width !== b.width || a.height !== b.height) return 1;
      let count = 0;
      for (let i = 0; i < a.data.length; i += 4)
        if ([0, 1, 2].some((c) => Math.abs(a.data[i + c] - b.data[i + c]) > 40)) count++;
      return count / (a.width * a.height);
    },
    [a, b].map((file) => file.toString("base64")),
  );

let failed = 0;
const chosen = cases.filter(([name]) => !only || only === name);
try {
  for (const [name, style, attributes = 'width="40" height="20"', script = ""] of chosen) {
    const sheet =
      style === null
        ? ""
        : `<style>body{margin:0;background:#224}canvas{position:absolute;${style}}</style>`;
    writeFileSync(
      join(folder, "page.html"),
      `<!doctype html>${sheet}<canvas ${attributes}></canvas><script type="module" src="./page.js"></script>`,
    );
    writeFileSync(join(folder, "page.js"), start + script);
    logged = [];
    await page.goto(`http://127.0.0.1:${server.address().port}/page.html`);
    await page.waitForTimeout(1000);
    const expected = await page.screenshot();
    const shot = join(folder, "native.png");
    const output = execFileSync(
      fileURLToPath(new URL("run.sh", import.meta.url)),
      [join(folder, "page.html"), "--offscreen", "--seconds=1", "--shot=" + shot],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 },
    );
    const said = output.trim().split("\n").slice(0, -1).filter((line) => !line.startsWith("wgpu-bun: "));
    const share = await difference(expected, readFileSync(shot));
    if (share < 0.001 && said.join("\n") === logged.join("\n")) continue;
    failed++;
    console.error(
      `${name}\n  ${(share * 100).toFixed(2)}% of the pixels differ\n  Chrome: ${logged}\n  native: ${said}`,
    );
  }
} finally {
  server.close();
  await browser.close();
  rmSync(folder, { recursive: true, force: true });
}
console.log(`${chosen.length - failed} of ${chosen.length} canvas cases are the same as in Chrome`);
process.exit(failed ? 1 : 0);
