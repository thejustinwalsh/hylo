// The first thing in the window: a themed page with the progress of the
// pipelines that the game will need. It stays until the game draws.
import type { Recording } from "../../../packages/bundler/src/recordings.ts";
import type { createHost } from "../webgpu/host.ts";
import type { NativeDevice, NativeTexture } from "../webgpu/types/wgpu-bun";
import { DomDocument, DomElement } from "./dom.ts";
import { Overlay } from "./overlay.ts";
import { precachePipelines } from "./pipeline-recorder.ts";

export interface SplashReport {
  pipelines: number;
  failures: string[];
  /** Until the last pipeline was ready. */
  precacheMs: number;
  /** Until the game's first frames, with the time that the page asked for. */
  totalMs: number;
  frames: number;
}

/** Resolves when no frame of the device waits for the window any more. */
export async function finishPresents(device: NativeDevice): Promise<void> {
  const gpu = device as unknown as GPUDevice;
  // Work that follows the last present ends only after it.
  const fence = gpu.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_DST });
  const encoder = gpu.createCommandEncoder();
  encoder.clearBuffer(fence);
  gpu.queue.submit([encoder.finish()]);
  await gpu.queue.onSubmittedWorkDone();
  fence.destroy();
}

/** What the host tells a splash page. */
export function updateSplash(
  document: DomDocument,
  title: string,
  progress: number,
  ready: boolean,
) {
  const root = document.documentElement as DomElement;
  const style = root.style as unknown as CSSStyleDeclaration;
  style.setProperty("--progress", progress.toFixed(3));
  root.setAttribute("data-state", ready ? "ready" : "loading");
  for (const element of document.querySelectorAll("[data-progress]"))
    (element as DomElement).textContent = Math.floor(progress * 100) + "%";
  for (const element of document.querySelectorAll("[data-title]"))
    if ((element as DomElement).textContent !== title) (element as DomElement).textContent = title;
}

const milliseconds = (document: DomDocument, name: string) =>
  Math.max(0, Number((document.documentElement as DomElement).getAttribute(name)) || 0);

export interface SplashOptions {
  html: string;
  title: string;
  recording?: Recording;
  /** Draw to a texture, and leave the window closed. */
  offscreen: boolean;
  /** Sees each composed frame, for a screenshot or a video. */
  onFrame?(device: NativeDevice, texture: NativeTexture, progress: number): Promise<void> | void;
  /** Replaces the work with this many seconds of made-up progress, to design a page. */
  preview?: number;
}

/**
 * Opens the window with the splash page and starts to make the pipelines. The
 * caller draws it with `tick` until its own first frame is ready.
 */
export async function openSplash(host: ReturnType<typeof createHost>, options: SplashOptions) {
  const started = performance.now();
  const elapsed = () => performance.now() - started;
  const { recording, offscreen, preview } = options;
  // The game has a device of its own. Metal keeps what this one compiled.
  const device = await host.requestSplashDevice();
  const gpu = device as unknown as GPUDevice;
  device.onuncapturederror = () => {};
  const format = host.gpu.getPreferredCanvasFormat() as GPUTextureFormat;
  let size = host.metrics;
  const scale = () => host.metrics.pixelWidth / host.metrics.width;
  const document = new DomDocument(options.html, { ...size, scale: scale() });
  const least = milliseconds(document, "data-min-ms");
  const exit = milliseconds(document, "data-exit-ms");
  const overlay = new Overlay(device, format);
  let spare: GPUTexture | undefined;
  const texture = () => {
    spare ??= gpu.createTexture({
      size: { width: size.pixelWidth, height: size.pixelHeight },
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    return spare as unknown as NativeTexture;
  };

  const total = preview ? 100 : Object.keys(recording?.pipelines ?? {}).length;
  let done = 0;
  let failures: string[] = [];
  let precacheMs = 0;
  const work = (
    recording && !preview
      ? precachePipelines(gpu, recording, () => done++)
      : Promise.resolve<string[]>([])
  ).then((result) => {
    failures = result;
    precacheMs = elapsed();
  });

  let frames = 0;
  let covered = false;
  let readyAt = Infinity;
  const progress = () => (total ? done / total : 1);
  updateSplash(document, options.title, progress(), false);
  if (!offscreen) {
    // The first paint loads the fonts. Do it before the window opens, so that
    // the window never shows without a picture.
    overlay.draw(document, performance.now(), texture(), true);
    host.setVisible(true);
    host.context.configure({
      device,
      format: format as "bgra8unorm",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
  }

  return {
    /** Resolves when every pipeline is made. */
    work,
    /** Draw one frame. */
    async tick() {
      if (preview) done = Math.min(total, Math.floor((elapsed() / 1000 / preview) * total));
      if (host.metrics !== size) {
        size = host.metrics;
        document.resize(size.pixelWidth, size.pixelHeight, scale());
        spare?.destroy();
        spare = undefined;
      }
      updateSplash(document, options.title, progress(), elapsed() >= readyAt);
      const target = offscreen
        ? texture()
        : host.context.prepareFrame()
          ? host.context.getCurrentTexture()
          : undefined;
      if (target) {
        overlay.draw(document, performance.now(), target, true);
        await options.onFrame?.(device, target, progress());
        if (!offscreen) host.context.presentFrame();
        frames++;
      }
      host.gpu.processEvents();
      covered = !target;
      const wait = offscreen ? 8 : covered ? 16 : 0;
      await new Promise((next) => (wait ? setTimeout(next, wait) : setImmediate(next)));
    },
    progress,
    /** The page behind the splash can show. */
    ready() {
      if (readyAt === Infinity) readyAt = Math.max(elapsed(), least);
    },
    /** The splash was ready for as long as its page asked. */
    get over() {
      // The host opens the window after three frames. macOS shows none behind another window.
      return (frames > 3 || covered) && elapsed() >= readyAt + exit;
    },
    /** Give the window to the page. */
    async close(): Promise<SplashReport> {
      document.close();
      // The page presents from another GPU queue, so a frame still waiting in this
      // one could reach the window after the page's first.
      if (!offscreen) await finishPresents(device);
      if (!offscreen) host.context.unconfigure();
      spare?.destroy();
      device.destroy();
      return { pipelines: total, failures, precacheMs, totalMs: elapsed(), frames };
    },
  };
}
