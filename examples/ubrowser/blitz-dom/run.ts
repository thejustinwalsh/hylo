// Run a built Vite game in the native window: Blitz owns the document, the
// game's WebGPU canvas renders to the window surface, and the painted document
// is drawn over it. Pass the build's index.html.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { install, makeEventTarget, type UbEvent } from "../../../packages/ubrowser/core.ts";
import { globals, readTexture } from "../webgpu/binding.ts";
import { createHost } from "../webgpu/host.ts";
import { DomDocument, DomElement, type DomEvent } from "./dom.ts";
import { patchWgpuBun } from "./gpu.ts";
import { CanvasElement, ImageElement } from "./media.ts";
import { Overlay } from "./overlay.ts";
import { Recorder } from "./record.ts";
import { transformNativeCss } from "../dom-composition/native-css.mjs";

const args = process.argv.slice(2);
const option = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const page = args.find((arg) => !arg.startsWith("--"));
if (!page) throw new Error("usage: run.ts <dist/index.html> [--play=script.ts] [--seconds=N] [--record=out.mp4] [--offscreen]");
const pagePath = resolve(page);
const recordPath = option("record");
// A locked or covered display gives the window no drawable. This mode composes
// every frame into a texture instead, with the same document, input and game.
const offscreen = args.includes("--offscreen");
const seconds = Number(option("seconds") ?? Infinity);

const host = createHost({ title: "Hylo μBrowser", width: 1280, height: 800 });
Object.assign(globalThis, host.globals);
patchWgpuBun(join(dirname(pagePath), "hylo-canvas"));

// Inline the built stylesheet; Blitz has no network provider here. Scripts run below.
const scripts: string[] = [];
const local = (url: string) => resolve(dirname(pagePath), url);
const html = readFileSync(pagePath, "utf8")
  .replace(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g, (_, src) => (scripts.push(src), ""))
  .replace(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_, href) =>
    `<style>${transformNativeCss(readFileSync(local(href), "utf8")).css}</style>`);

let rendered = false;
const scale = () => host.metrics.pixelWidth / host.metrics.width;
const document = new DomDocument(
  html,
  { pixelWidth: host.metrics.pixelWidth, pixelHeight: host.metrics.pixelHeight, scale: scale() },
  (owner, handle, tag) =>
    tag === "canvas"
      ? new CanvasElement(owner, handle, windowContext)
      : tag === "img"
        ? new ImageElement(owner, handle)
        : new DomElement(owner, handle),
);

let presenting: CanvasElement | undefined;
let spare: GPUTexture | undefined;
function windowContext(canvas: CanvasElement) {
  if (presenting && presenting !== canvas) throw new Error("The window presents one WebGPU canvas");
  presenting = canvas;
  document.cutout(canvas);
  return {
    canvas,
    // Nothing is painted behind the window, so its surface is always opaque.
    configure: (options: { usage?: number }) =>
      offscreen ||
      host.context.configure({
        ...(options as Parameters<typeof host.context.configure>[0]),
        usage:
          (options.usage ?? globals.GPUTextureUsage.RENDER_ATTACHMENT) |
          (recordPath ? globals.GPUTextureUsage.COPY_SRC : 0),
        alphaMode: "opaque",
      }),
    unconfigure: () => host.context.unconfigure(),
    getCurrentTexture() {
      rendered = true;
      if (!offscreen && host.context.prepareFrame()) {
        return host.context.getCurrentTexture();
      }
      // The first frame configures the surface, which can leave it without a
      // drawable. A page can always render, so give it a texture instead.
      const { pixelWidth: width, pixelHeight: height } = host.metrics;
      if (spare?.width !== width || spare.height !== height) {
        spare?.destroy();
        spare = (host.device as unknown as GPUDevice).createTexture({
          size: { width, height },
          format: host.gpu.getPreferredCanvasFormat() as GPUTextureFormat,
          usage: globals.GPUTextureUsage.RENDER_ATTACHMENT | globals.GPUTextureUsage.COPY_SRC,
        });
      }
      return spare;
    },
  };
}

const events = makeEventTarget();
host.platform.document = Object.assign(document, events) as never;
let pressed = false;
const canvas = host.platform.canvas;
canvas.dispatchEvent = (event: UbEvent) => {
  const { clientX, clientY } = event as UbEvent & { clientX: number; clientY: number };
  if (event.type === "pointerdown") pressed = true;
  if (event.type === "pointerup") pressed = false;
  const target = document.pointerTarget(clientX, clientY, pressed);
  return target ? target.dispatchEvent(event as DomEvent) : true;
};

const stored = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => stored.get(String(key)) ?? null,
    setItem: (key: string, value: unknown) => void stored.set(String(key), String(value)),
    removeItem: (key: string) => void stored.delete(String(key)),
    clear: () => stored.clear(),
  },
  // Desktop defaults. No query of the pointer or motion preference matches.
  matchMedia: (media: string) => ({ media, matches: false, ...makeEventTarget() }),
  HTMLElement: DomElement,
  HTMLCanvasElement: CanvasElement,
  HTMLImageElement: ImageElement,
});

const frames = { count: 0, painted: 0, paint: 0, script: 0 };
const errors: string[] = [];
// Libraries such as three.js log a failure and carry on without drawing.
const logError = console.error;
console.error = (...values: unknown[]) => {
  const message = values.map(String).join(" ");
  // wgpu-bun announces its adapter on stderr.
  if (!message.startsWith("wgpu-bun: device on ")) errors.push(message);
  logError(...values);
};
let overlay: Overlay | undefined;
let recorder: Recorder | undefined;
canvas.present = () => {
  if (!rendered) return;
  rendered = false;
  overlay ??= new Overlay(host.device!, host.gpu.getPreferredCanvasFormat());
  const onscreen = !offscreen && host.context.prepareFrame();
  const texture = onscreen
    ? host.context.getCurrentTexture()
    : (spare as unknown as ReturnType<typeof host.context.getCurrentTexture>);
  const start = performance.now();
  if (overlay.draw(document, start, texture)) frames.painted++;
  frames.paint += performance.now() - start;
  recorder?.capture(host.device!, texture);
  if (onscreen) host.context.presentFrame();
  frames.count++;
};

const { audio } = await import("../webgpu/audio/provider.ts");
type Pointer = { clientX: number; clientY: number; buttons: number };
const scripted: { pointer?: Pointer } = {};
const play = option("play") ? await import(resolve(option("play")!)) : undefined;
if (play) {
  const { pointerFromState } = await import("../../../packages/ubrowser/core.ts");
  host.optional.input!.pointer = pointerFromState(
    () => scripted.pointer ?? { clientX: 0, clientY: 0, buttons: 0 },
  );
}
const session = install(host.platform, {
  ...host.optional,
  audio,
  baseUrl: pathToFileURL(pagePath).href,
});
// Unbundled code can mix `window.x` and bare `x`, so here they are one object.
// A native build resolves both at compile time instead.
Object.assign(globalThis, { window: globalThis, self: globalThis });
addEventListener("resize", () =>
  document.resize(host.metrics.pixelWidth, host.metrics.pixelHeight, scale()),
);
addEventListener("error", (event) => errors.push(String((event as ErrorEvent).message)));

for (const src of scripts) await import(local(src));
host.device!.onuncapturederror = (event) => errors.push(event.error.message);
if (recordPath) recorder = new Recorder(recordPath, host.metrics, readTexture);

const started = performance.now();
let done = false;
const script = play
  ?.default({
    window: globalThis,
    document,
    sleep: (ms: number) => new Promise((wake) => setTimeout(wake, ms)),
    press(scancode: number) {
      host.pushKey(scancode, true);
      host.pushKey(scancode, false);
    },
    point: (clientX: number, clientY: number, buttons = 0) =>
      void (scripted.pointer = { clientX, clientY, buttons }),
  })
  .then(
    (result: unknown) => console.log("script:", JSON.stringify(result)),
    (error: unknown) => errors.push(String((error as Error)?.stack ?? error)),
  )
  .finally(() => (done = true));

while (!done && performance.now() - started < seconds * 1000 && !errors.length) {
  const before = performance.now();
  if (host.step(session, before) === "closed") break;
  frames.script += performance.now() - before;
  await recorder?.settle();
  // Presentation waits for the display. Off screen, pace at 60 Hz.
  const wait = offscreen ? 1000 / 60 - (performance.now() - before) : 0;
  await new Promise((next) => (wait > 1 ? setTimeout(next, wait) : setImmediate(next)));
}
void script;
const elapsed = (performance.now() - started) / 1000;
await recorder?.finish();
console.log(
  JSON.stringify({
    target: (offscreen ? "texture " : "window ") + host.metrics.pixelWidth + "x" + host.metrics.pixelHeight,
    seconds: +elapsed.toFixed(1),
    presented: frames.count,
    fps: +(frames.count / elapsed).toFixed(1),
    documentPaints: frames.painted,
    paintMs: +(frames.paint / frames.count).toFixed(2),
    frameMs: +(frames.script / frames.count).toFixed(2),
    rssMb: Math.round(process.memoryUsage().rss / 1e6),
    acquisitions: host.context.acquisitions,
    errors,
  }),
);
document.close();
process.exit(errors.length ? 1 : 0);
