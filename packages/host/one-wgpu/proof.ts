// Draws a game texture and a Blitz document in one frame, and compares the two
// ways to get the document's picture to the page's GPU device: copied through
// memory, and painted there directly. Opens no visible window.
//   proof.ts pixels <folder>     save each composed picture; compare both ways if possible
//   proof.ts compare <a> <b>     compare the pictures of two runs, for two libraries
//   proof.ts bench <copy|direct> [width] [height] [frames]
//   proof.ts retained           compare retained HUD pixels with complete repaints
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

const finish = (report: object, failed = false) => {
  if (errors.length) console.error(errors.join("\n"));
  console.log(JSON.stringify({ sharedGpu: !!sharedGpu(), ...report, errors: errors.length }));
  process.exit(errors.length || failed ? 1 : 0);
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
} else if (mode === "retained") {
  if (!sharedGpu()) throw new Error("This library cannot paint on the page's device");
  const html = `<!doctype html><html><head><style>
html,body{margin:0;height:100%}
body{font:24px monospace;color:#fff}
#value{position:absolute;top:16px;left:24px;white-space:nowrap}
#clock{position:absolute;top:16px;right:24px;color:#bdf}
#meter{position:absolute;top:94px;left:24px;width:100px;height:12px}
#controls{position:absolute;right:22px;bottom:20px;display:flex;gap:10px}
#controls b{width:54px;height:54px;border-radius:50%;border:2px solid #8cdef1;
 display:grid;place-items:center;background:linear-gradient(#39708ccc,#1a2848e6);
 box-shadow:0 2px 8px #1238}
#glow{position:absolute;left:30px;bottom:54px;width:122px;height:56px;filter:blur(2px)}
#glow b{display:block;width:32px;height:28px;background:#f63;filter:blur(3px)}
</style></head><body><div id="value"></div><div id="clock"></div>
<div id="meter"></div><div id="glow"><b></b></div>
<div id="controls"><b>+</b><b>−</b></div></body></html>`;

  type Viewport = { width: number; height: number; scale: number };
  type State = { value: string; clock: string; top: number; left: number; shadow: string; meter: string };
  const defaultViewport: Viewport = { width: 640, height: 432, scale: 1 };
  const first: State = { value: "POWER 10", clock: "0:01", top: 16, left: 24, shadow: "none", meter: "#4bd" };
  const makeDocument = ({ width, height, scale }: Viewport) =>
    new DomDocument(html, { pixelWidth: width, pixelHeight: height, scale });
  function update(document: InstanceType<typeof DomDocument>, value: State, previous?: State) {
    const score = document.querySelector("#value")!;
    if (value.value !== previous?.value) score.textContent = value.value;
    if (value.clock !== previous?.clock)
      document.querySelector("#clock")!.textContent = value.clock;
    if (value.top !== previous?.top) score.style.top = `${value.top}px`;
    if (value.left !== previous?.left) score.style.left = `${value.left}px`;
    if (value.shadow !== previous?.shadow) score.style.textShadow = value.shadow;
    if (value.meter !== previous?.meter)
      document.querySelector("#meter")!.style.backgroundColor = value.meter;
  }
  function texture({ width, height }: Viewport, retained: boolean) {
    return device.createTexture({
      size: { width, height },
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC |
        (retained ? GPUTextureUsage.COPY_DST : 0),
    });
  }
  const pixels = async (target: GPUTexture) =>
    new Uint8Array((await readTexture(native, target as never)).pixels);
  function prepare(document: InstanceType<typeof DomDocument>, time: number) {
    const layers = document.paint(time);
    if (layers > 1 || !document.layerAreas(0).length) {
      throw new Error("Expected a single nonempty HUD layer");
    }
    return layers;
  }
  function rawPaint(document: InstanceType<typeof DomDocument>, time: number, target: GPUTexture) {
    prepare(document, time);
    return document.layer(0, target as never).changed;
  }

  // An ordinary full redraw would overwrite this pixel below all changing ink.
  // Keep the sentinel in a separate texture so every image comparison is unmodified.
  const probe = makeDocument(defaultViewport);
  probe.share(native);
  const probeTarget = texture(defaultViewport, true);
  update(probe, first);
  if (!rawPaint(probe, 0, probeTarget)) throw new Error("Initial probe paint failed");
  const before = await pixels(probeTarget);
  const glowEdge = (335 * defaultViewport.width + 64) * 4 + 3;
  if (!before[glowEdge]) throw new Error("Expected lower nested blur outside its opaque fill");
  const marker = [237, 63, 192, 255];
  device.queue.writeTexture(
    { texture: probeTarget, origin: { x: 2, y: defaultViewport.height - 1 } },
    new Uint8Array(marker),
    {},
    [1, 1],
  );
  update(probe, { ...first, meter: "#a5f" }, first);
  if (!rawPaint(probe, 16, probeTarget)) throw new Error("Changed fill probe paint failed");
  const after = await pixels(probeTarget);
  const offset = ((defaultViewport.height - 1) * defaultViewport.width + 2) * 4;
  const partial = marker.every((value, index) => after[offset + index] === value);
  const upper = defaultViewport.width * 128 * 4;
  if (!compare(before.subarray(0, upper), after.subarray(0, upper)).pixels) {
    throw new Error("Probe did not change the upper HUD");
  }
  probeTarget.destroy();
  probe.close();

  const still = { shadow: "1px 2px 4px #101822" };
  const steps: {
    name: string;
    change?: Partial<State>;
    abandon?: Partial<State>;
    viewport?: Viewport;
    replace?: boolean;
  }[] = [
    { name: "initial" },
    { name: "change-fill", change: { meter: "#fa5" } },
    { name: "text-and-clock", change: { value: "POWER 11", clock: "0:02" } },
    { name: "pause" },
    { name: "before-abandon", change: { value: "POWER 999", top: 96 } },
    {
      name: "abandon-before-mutation",
      abandon: { value: "POWER 88", top: 16 },
      change: { value: "2", top: 16, clock: "0:03" },
    },
    {
      name: "replace-same-size-with-pending-change",
      change: { value: "POWER 12" },
      replace: true,
    },
    { name: "add-shadow", change: still },
    { name: "shadowed-text", change: { value: "POWER 98", clock: "0:03" } },
    { name: "shorten", change: { value: "9" } },
    { name: "move-shadowed", change: { top: 52, left: 84 } },
    { name: "change-shadow", change: { shadow: "2px 1px 6px #310c26" } },
    { name: "pause-shadow" },
    { name: "replace-same-size", replace: true },
    { name: "change-after-replace", change: { value: "POWER 42", top: 18 } },
    { name: "rescale-same-size", viewport: { ...defaultViewport, scale: 1.5 } },
    { name: "fractional-scale-text", change: { value: "3", clock: "0:04" } },
    { name: "resize", viewport: { width: 816, height: 578, scale: 2 } },
    { name: "resize-text", change: { value: "POWER 74", top: 24, left: 16 } },
    { name: "remove-shadow", change: { shadow: "none" } },
    { name: "pause-after-resize" },
  ];

  let viewport = defaultViewport;
  let state = first;
  let retained = texture(viewport, true);
  let composed = canvas(viewport.width, viewport.height);
  let composedReference = canvas(viewport.width, viewport.height);
  const live = makeDocument(viewport);
  const full = makeDocument(viewport);
  const over = makeDocument(viewport);
  const overlay = new Overlay(native, format);
  const overlayReference = new Overlay(native, format);
  for (const document of [live, full]) document.share(native);
  for (const document of [live, full, over]) update(document, state);
  const rawResult: Parameters<typeof total>[0] = [];
  const compositionResult: Parameters<typeof total>[0] = [];
  const painted: string[] = [];
  let previous: Uint8Array | undefined;
  for (const [index, step] of steps.entries()) {
    const time = index * 16;
    const dimensionsChanged =
      step.viewport &&
      (step.viewport.width !== viewport.width || step.viewport.height !== viewport.height);
    if (step.viewport) {
      viewport = step.viewport;
      for (const document of [live, full, over]) {
        document.resize(viewport.width, viewport.height, viewport.scale);
      }
    }
    if (dimensionsChanged) {
      retained.destroy();
      retained = texture(viewport, true);
      composed.destroy();
      composedReference.destroy();
      composed = canvas(viewport.width, viewport.height);
      composedReference = canvas(viewport.width, viewport.height);
    }
    const next = { ...state, ...step.change };
    const abandoned = { ...state, ...step.abandon };
    for (const document of [live, over]) {
      if (step.abandon) {
        // Record the intermediate scene without committing it to a texture.
        update(document, abandoned, state);
        if (prepare(document, time - 8) !== 1) throw new Error("No intermediate scene to abandon");
      }
      update(document, next, abandoned);
    }
    update(full, next, state);
    state = next;

    // Prepare with the old target still alive to force a target identity check
    // when we immediately paint on a different texture of the same size.
    prepare(live, time);
    if (step.replace) {
      const retired = retained;
      retained = texture(viewport, true);
      retired.destroy();
    }
    const changed = live.layer(0, retained as never).changed;
    if (changed) painted.push(step.name);
    const redraw = texture(viewport, false);
    if (!rawPaint(full, time, redraw)) throw new Error(`Full redraw failed: ${step.name}`);
    const a = await pixels(retained);
    const b = await pixels(redraw);
    redraw.destroy();
    if (previous && previous.length === b.length) {
      const different = !!compare(previous, b).pixels;
      if (different !== !!(step.change || step.viewport)) {
        throw new Error(`Unexpected change in full reference: ${step.name}`);
      }
    }
    const expectPaint = index === 0 || !!(step.change || step.viewport || step.replace);
    if (changed !== expectPaint) throw new Error(`Unexpected retained paint status: ${step.name}`);
    rawResult.push({ name: step.name, a, b });
    previous = b;

    // A fresh independent document forces Overlay to allocate and fully paint a
    // new layer. The retained Overlay follows its normal per-frame entry point.
    const reference = makeDocument(viewport);
    update(reference, state);
    game(composed, 1 + index / 10);
    overlay.draw(over, time, composed as never);
    game(composedReference, 1 + index / 10);
    if (!overlayReference.draw(reference, time, composedReference as never)) {
      throw new Error(`Full composition failed: ${step.name}`);
    }
    compositionResult.push({
      name: step.name,
      a: await pixels(composed),
      b: await pixels(composedReference),
    });
    reference.close();
  }
  for (const document of [live, full, over]) document.close();
  for (const target of [retained, composed, composedReference]) target.destroy();
  const raw = total(rawResult);
  const composition = total(compositionResult);
  finish(
    { partial, painted, raw, composition },
    !partial || !!(raw.different || composition.different),
  );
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
} else throw new Error("usage: proof.ts pixels|compare|bench|retained, see the top of the file");
