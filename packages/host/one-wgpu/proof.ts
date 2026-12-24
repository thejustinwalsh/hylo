// Draws a game texture and a Blitz document in one frame, and compares the two
// ways to get the document's picture to the page's GPU device: copied through
// memory, and painted there directly. Opens no visible window.
//   proof.ts pixels <folder>     save each composed picture; compare both ways if possible
//   proof.ts compare <a> <b>     compare the pictures of two runs, for two libraries
//   proof.ts bench <copy|direct> [width] [height] [frames]
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cases, document as caseDocument, size as caseSize } from "../blitz-dom/css-cases.mjs";

type Result = { pictures: number; different: number; worst: number; pixels: number; names: string[] };
function compare(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) throw new Error("The pictures have different sizes");
  let worst = 0;
  let pixels = 0;
  for (let i = 0; i < a.length; i += 4) {
    let most = 0;
    for (let c = 0; c < 4; c++) most = Math.max(most, Math.abs(a[i + c]! - b[i + c]!));
    if (most) pixels++;
    worst = Math.max(worst, most);
  }
  return { worst, pixels };
}
function total(rows: { name: string; a: Uint8Array; b: Uint8Array }[]): Result {
  const result: Result = { pictures: 0, different: 0, worst: 0, pixels: 0, names: [] };
  for (const { name, a, b } of rows) {
    const { worst, pixels } = compare(a, b);
    result.pictures++;
    if (!worst) continue;
    result.different++;
    result.pixels += pixels;
    result.worst = Math.max(result.worst, worst);
    result.names.push(`${name}: ${pixels} pixels, up to ${worst}`);
  }
  return result;
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "compare") {
  const [a, b] = rest as [string, string];
  const names = readdirSync(a).sort();
  if (names.join() !== readdirSync(b).sort().join()) throw new Error("The folders differ");
  const load = (folder: string, name: string) => new Uint8Array(readFileSync(join(folder, name)));
  console.log(
    JSON.stringify(total(names.map((name) => ({ name, a: load(a, name), b: load(b, name) })))),
  );
  process.exit(0);
}

const began = performance.now();
const { createHost } = await import("../webgpu/host.ts");
const { globals, readTexture } = await import("../webgpu/binding.ts");
const { DomDocument } = await import("../blitz-dom/dom.ts");
const { Overlay } = await import("../blitz-dom/overlay.ts");
const { sharedGpu } = await import("../blitz-dom/shared-gpu.ts");
const { patchWgpuBun } = await import("../blitz-dom/gpu.ts");
Object.assign(globalThis, {
  GPUTextureUsage: globals.GPUTextureUsage,
  GPUBufferUsage: globals.GPUBufferUsage,
});
patchWgpuBun(() => undefined);

const host = createHost({ title: "one wgpu", width: 320, height: 240, offscreen: true });
const native = (await (await host.gpu.requestAdapter())!.requestDevice())!;
const errors: string[] = [];
native.onuncapturederror = (event) => void errors.push(event.error.message);
const device = native as unknown as GPUDevice;
const format = host.gpu.getPreferredCanvasFormat() as GPUTextureFormat;
let uploads = 0;
const write = device.queue.writeTexture;
device.queue.writeTexture = function (this: GPUQueue, ...args: Parameters<typeof write>) {
  uploads++;
  return write.apply(this, args);
};

const module = device.createShaderModule({
  code: `
@group(0) @binding(0) var<uniform> time: vec4f;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let wave = sin(at.x * 0.05 + time.x) * cos(at.y * 0.07 - time.x);
  return vec4f(0.5 + 0.5 * wave, fract(at.y * 0.01), fract(at.x * 0.013), 1.0);
}`,
});
const pipeline = device.createRenderPipeline({
  layout: "auto",
  vertex: { module, entryPoint: "vertex" },
  fragment: { module, entryPoint: "fragment", targets: [{ format }] },
});
const time = device.createBuffer({
  size: 16,
  usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
});
const group = device.createBindGroup({
  layout: pipeline.getBindGroupLayout(0),
  entries: [{ binding: 0, resource: { buffer: time } }],
});
const canvas = (width: number, height: number) =>
  device.createTexture({
    size: { width, height },
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
function game(target: GPUTexture, seconds: number) {
  device.queue.writeBuffer(time, 0, new Float32Array([seconds, 0, 0, 0]));
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store" }],
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.draw(3);
  pass.end();
  device.queue.submit([encoder.finish()]);
}

/** A page over the game. `direct` false keeps the copy through memory. */
function open(html: string, width: number, height: number, direct: boolean) {
  const document = new DomDocument(html, { pixelWidth: width, pixelHeight: height, scale: 1 });
  if (!direct) document.share = () => false;
  return { document, overlay: new Overlay(native, format) };
}

const hud = `<!doctype html><html><head><style>
html,body{margin:0;height:100%}body{color:#fff;font:18px sans-serif}
.bar{position:absolute;left:24px;top:24px;width:420px;padding:16px;border-radius:18px;
 background:rgba(10,20,40,.45);backdrop-filter:blur(14px) saturate(1.4);box-shadow:0 8px 30px rgba(0,0,0,.5)}
.fill{height:14px;border-radius:7px;background:linear-gradient(90deg,#4cf,#a6f)}
.score{position:absolute;right:24px;top:24px;font-size:44px;text-shadow:0 2px 8px #000}
.card{position:absolute;left:50%;bottom:32px;width:560px;height:150px;margin-left:-280px;
 border-radius:24px;background:rgba(255,255,255,.16);border:2px solid rgba(255,255,255,.5);
 backdrop-filter:blur(6px);opacity:.92}
.card i{display:inline-block;width:72px;height:72px;margin:38px 12px;border-radius:50%;
 background:radial-gradient(circle at 30% 30%,#fff,#f60);filter:drop-shadow(0 4px 6px #000)}
</style></head><body><div class="bar"><p id="label">Level 1</p><div class="fill" id="fill"></div></div>
<div class="score" id="score">0</div>
<div class="card"><i></i><i></i><i></i><i></i><i></i></div></body></html>`;

const finish = (report: object) => {
  if (errors.length) console.error(errors.join("\n"));
  console.log(JSON.stringify({ sharedGpu: !!sharedGpu(), ...report, errors: errors.length }));
  process.exit(errors.length ? 1 : 0);
};

if (mode === "pixels") {
  const folder = rest[0]!;
  mkdirSync(folder, { recursive: true });
  const small = [caseSize.width, caseSize.height] as const;
  const pages: [string, string, number, number][] = [
    ...cases.map(([name, css, body], index): [string, string, number, number] => {
      // Without its background, so that the game shows.
      const page = caseDocument(css, body).replace(/background:repeating-linear-gradient[^}]*}/, "}");
      return [String(index).padStart(3, "0") + " " + name.replace(/\W+/g, "-"), page, ...small];
    }),
    ["hud", hud, 1280, 800],
  ];
  const rows: Parameters<typeof total>[0] = [];
  const counted = { copy: 0, direct: 0 };
  for (const [name, html, width, height] of pages) {
    const pictures: Uint8Array[] = [];
    for (const direct of sharedGpu() ? [false, true] : [false]) {
      const { document, overlay } = open(html, width, height, direct);
      document.querySelector("[autofocus]")?.focus();
      const target = canvas(width, height);
      const before = uploads;
      // The second frame repaints into the same textures.
      for (const frame of [0, 1]) {
        if (name === "hud") document.querySelector("#score")!.textContent = String(frame * 730);
        game(target, 1 + frame);
        overlay.draw(document, 0, target as never);
      }
      counted[direct ? "direct" : "copy"] += uploads - before;
      pictures.push(new Uint8Array((await readTexture(native, target as never)).pixels));
      document.close();
      target.destroy();
    }
    writeFileSync(join(folder, name + ".raw"), pictures[0]!);
    if (pictures[1]) rows.push({ name, a: pictures[0]!, b: pictures[1] });
  }
  finish({ saved: pages.length, uploads: counted, copyAndDirect: total(rows) });
} else if (mode === "bench") {
  const direct = rest[0] === "direct";
  if (direct && !sharedGpu()) throw new Error("This library cannot paint on the page's device");
  const [width = 1280, height = 800, count = 300] = rest.slice(1).map(Number);
  const { document, overlay } = open(hud, width, height, direct);
  const [score, fill] = [document.querySelector("#score")!, document.querySelector("#fill")!];
  const target = canvas(width, height);
  const draws: number[] = [];
  const frames: number[] = [];
  let first = 0;
  let cpu = process.cpuUsage();
  let from = 0;
  const warm = 60;
  for (let i = 0; i < count + warm; i++) {
    if (i === warm) {
      cpu = process.cpuUsage();
      from = uploads;
    }
    score.textContent = String(i * 37);
    (fill as unknown as HTMLElement).style.width = (i % 100) + "%";
    const start = performance.now();
    game(target, i / 60);
    const before = performance.now();
    overlay.draw(document, i * 16, target as never);
    const after = performance.now();
    await device.queue.onSubmittedWorkDone();
    if (!i) first = performance.now() - began;
    if (i < warm) continue;
    draws.push(after - before);
    frames.push(performance.now() - start);
  }
  const used = process.cpuUsage(cpu);
  const at = (values: number[], rank: number) =>
    +values.sort((a, b) => a - b)[Math.floor(values.length * rank)]!.toFixed(3);
  const footprint = Bun.spawnSync(["footprint", "-p", String(process.pid)]).stdout.toString();
  finish({
    direct,
    size: `${width}x${height}`,
    frames: count,
    uploadsPerFrame: (uploads - from) / count,
    overlayMs: { median: at(draws, 0.5), p95: at(draws, 0.95) },
    frameWithGpuMs: { median: at(frames, 0.5), p95: at(frames, 0.95) },
    cpuMsPerFrame: +((used.user + used.system) / 1000 / count).toFixed(3),
    firstFrameMs: +first.toFixed(1),
    rssMb: Math.round(process.memoryUsage().rss / 1e6),
    footprint: /Footprint: ([\d.]+ \w+)/.exec(footprint)?.[1],
  });
} else throw new Error("usage: proof.ts pixels|compare|bench, see the top of the file");
