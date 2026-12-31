// Runs a page in the native window: Blitz owns the document, the page's WebGPU
// canvas renders to the window surface, and the painted document is drawn over it.
import { documentKeyboard, documentPointer } from "./input.ts";
import {
  install,
  makeEvent,
  makeEventTarget,
  pointerFromState,
  type UbEvent,
} from "ubrowser/core";
import { globals, readTexture } from "../webgpu/binding.ts";
import type { Gamepads } from "../webgpu/gamepads.ts";
import { createHost } from "../webgpu/host.ts";
import type { NativeDevice, NativeTexture } from "../webgpu/types/wgpu-bun";
import { openShaders } from "../webgpu/shader-cache.ts";
import { audio } from "../webgpu/audio/provider.ts";
import { EventSource } from "../webgpu/event-source.ts";
import { FileReader, XMLSerializer } from "./file-reader.ts";
import { IntersectionObserver } from "./intersection-observer.ts";
import { createNavigation } from "./navigation.ts";
import { quit } from "./quit.ts";
import { DomDocument, DomElement, DomText, type DomEvent, getComputedStyle } from "./dom.ts";
import { cssFunctions, DOMPoint, DOMRect, navigatorFields, nodeClasses } from "./browser-basics.ts";
import { eventClasses, openCookies, openStorage } from "./browser-state.ts";
import { Cursors } from "./cursor.ts";
import type { Pointer as Handle } from "../runtime/bun.ts";
import { patchWgpuBun } from "./gpu.ts";
import { KeyframeEffect, ScriptAnimation } from "./animate.ts";
import { AudioElement, newAudio, setAudioContext, supportMediaElements } from "./audio-element.ts";
import { cloneImagesWith } from "../workers/image-messages.ts";
import { OffscreenGPU } from "./offscreen-gpu.ts";
import { enableOffscreenGPU, offscreen as offscreenClasses } from "./offscreen.ts";
import { bitmapFactory, ImageBitmap, ImageData } from "./images.ts";
import { CanvasElement, ImageElement, newImage, setMeasurements } from "./media.ts";
import { checkSizes, MutationObserver, ResizeObserver } from "./observers.ts";
import { type CanvasBox, canvasBox } from "./canvas-box.ts";
import { Overlay } from "./overlay.ts";
import { recordShaders } from "./record-shaders.ts";
import type { Recorder } from "./record.ts";
import { newOption } from "./select.ts";
import { DataTransfer } from "./data-transfer.ts";
import { matrixClass } from "./dom-matrix.ts";
import { PageFormData } from "./forms.ts";
import { MediaQueryList } from "./media-queries.ts";
import { openCacheStorage } from "./cache-storage.ts";
import { FileCache } from "./file-cache.ts";
import { filesAt } from "./page-files.ts";
import { sharedGpu } from "./shared-gpu.ts";
import { finishPresents, openSplash, type SplashReport } from "./splash.ts";
import { GPUPipelineError, installAsyncPipelines } from "../webgpu/async-pipelines.ts";
import { recordPipelines, replayPipelines } from "./pipeline-recorder.ts";
import { createScriptApi, type Script } from "../../../packages/bundler/src/script.ts";
import type { Recording } from "../../../packages/bundler/src/recordings.ts";
import { Trace, traceGpu } from "./trace.ts";
import { FrameTimes } from "../webgpu/frame-times.ts";
import { sourceOf, webPage } from "../workers/web-address.ts";

export interface PageOptions {
  title: string;
  /** A PNG file for the window's icon, where the system does not take it from the app. */
  icon?: string;
  /** HTML with its stylesheets inlined and its scripts removed. */
  html: string;
  baseUrl: string;
  /** A file that the build baked: the PNG of a 2D drawing, or `text.json`. */
  drawing(file: string): Uint8Array | undefined;
  /**
   * Compose frames into a texture instead of presenting them. A locked or
   * covered display gives the window no drawable.
   */
  offscreen?: boolean;
  /** The file of `localStorage`. Without it, the items are gone when the app quits. */
  storage?: string;
  /** App cache folder for public responses and, outside a dev session, downloaded images. */
  cache?: string;
  seconds?: number;
  /** End the run at the first error, for tests and recordings. A browser goes on, and so does a game. */
  stopOnError?: boolean;
  /**
   * The folder of precompiled Metal shaders. With `record`, the run writes
   * what it compiled there instead, for the build to pack.
   */
  shaders?: { directory: string; record?: boolean };
  /** Keep the pipelines that this session creates in a file, for a later build. */
  recordPipelines?: string;
  /** Create these pipelines at the end of the run, so that a build compiles them. */
  replay?: Recording;
  /** Pipelines to make on other threads before the page's code loads, and what to show then. */
  precache?: Recording;
  splash?: string;
  /** Report what each slow frame spent its time on. */
  trace?: boolean;
  /** Measure each frame, and the GPU's work in it. */
  times?: boolean;
  /** Drives the input for a test or a recording. */
  play?: Script;
  /** Runs beside a dev server, which serves the page at `baseUrl`. */
  dev?: {
    /** The page's file URL, for the fonts that the document loads. */
    documentUrl: string;
    reload(): void;
  };
  /** The command that starts the app again, for `location.reload()`. */
  restart?: string[];
  /** Where the page was when it started the app again. */
  resume?: Resume;
  createRecorder?: (metrics: { pixelWidth: number; pixelHeight: number }) => Recorder;
}

/** What a page keeps when it loads itself again. */
export interface Resume {
  href: string;
  session: Record<string, string>;
}

/**
 * Make `window` and the global object one, for code that is not bundled: it can mix
 * `window.x` and bare `x`. A native build resolves both at compile time instead.
 */
export function joinWindow(): void {
  const place = Object.getOwnPropertyDescriptor(globalThis.window, "location")!;
  const names = ["window", "self", "parent", "top", "frames"];
  Object.assign(globalThis, Object.fromEntries(names.map((name) => [name, globalThis])));
  Object.defineProperty(globalThis, "location", place);
}

/** The color of the page behind its elements. */
function pageColor(document: DomDocument): GPUColorDict {
  for (const element of [document.documentElement, document.body]) {
    const [r = 0, g = 0, b = 0, a = 1] = (
      String(getComputedStyle(element).backgroundColor).match(/[\d.]+/g) ?? []
    ).map(Number);
    if (a) return { r: r / 255, g: g / 255, b: b / 255, a: 1 };
  }
  const scheme = String(getComputedStyle(document.documentElement).colorScheme);
  const isDark = scheme.includes("dark") && (document.dark || !scheme.includes("light"));
  // Chrome's page colors.
  const level = isDark ? 18 / 255 : 1;
  return { r: level, g: level, b: level, a: 1 };
}
/** Whether there is something to see or to press in the page itself. */
const hasContent = (document: DomDocument) =>
  document
    .query("body *:not(script, style, noscript, canvas)")
    .some(
      (element) =>
        element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
        (/^(img|svg|button|input|select|textarea)$/.test(element.localName) ||
          element.childNodes.some((node) => node instanceof DomText && node.textContent.trim())),
    );

/** Install the browser APIs. Then call `splash`, load the page's scripts and call `run`. */
export function openPage(options: PageOptions) {
  const { html, offscreen = false, seconds = Infinity, play } = options;
  // Before the first device, so that every pipeline is seen.
  const shaders = options.shaders && openShaders(options.shaders.directory, options.shaders.record);
  const host = createHost({
    title: options.title,
    ...(options.icon && { icon: options.icon }),
    width: 1280,
    height: 800,
    offscreen,
    hidden: true,
    report: (error) => report(error),
  });
  enableOffscreenGPU(
    (canvas) =>
      new OffscreenGPU(
        canvas,
        (device) => (device as unknown) === host.device,
        (device, texture) =>
          readTexture(device as unknown as NativeDevice, texture as unknown as NativeTexture),
      ),
  );
  const gpu = host.globals as typeof host.globals & Record<string, unknown>;
  // Written out by name so that Bun can trim the runtime.
  Object.assign(globalThis, {
    GPU: gpu.GPU,
    GPUAdapter: gpu.GPUAdapter,
    GPUAdapterInfo: gpu.GPUAdapterInfo,
    GPUBindGroup: gpu.GPUBindGroup,
    GPUBindGroupLayout: gpu.GPUBindGroupLayout,
    GPUBuffer: gpu.GPUBuffer,
    GPUBufferUsage: gpu.GPUBufferUsage,
    GPUCanvasContext: gpu.GPUCanvasContext,
    GPUColorWrite: gpu.GPUColorWrite,
    GPUCommandBuffer: gpu.GPUCommandBuffer,
    GPUCommandEncoder: gpu.GPUCommandEncoder,
    GPUCompilationInfo: gpu.GPUCompilationInfo,
    GPUCompilationMessage: gpu.GPUCompilationMessage,
    GPUComputePassEncoder: gpu.GPUComputePassEncoder,
    GPUComputePipeline: gpu.GPUComputePipeline,
    GPUDevice: gpu.GPUDevice,
    GPUDeviceLostInfo: gpu.GPUDeviceLostInfo,
    GPUError: gpu.GPUError,
    GPUExternalTexture: gpu.GPUExternalTexture,
    GPUInternalError: gpu.GPUInternalError,
    GPUMapMode: gpu.GPUMapMode,
    GPUOutOfMemoryError: gpu.GPUOutOfMemoryError,
    GPUPipelineError,
    GPUPipelineLayout: gpu.GPUPipelineLayout,
    GPUQuerySet: gpu.GPUQuerySet,
    GPUQueue: gpu.GPUQueue,
    GPURenderBundle: gpu.GPURenderBundle,
    GPURenderBundleEncoder: gpu.GPURenderBundleEncoder,
    GPURenderPassEncoder: gpu.GPURenderPassEncoder,
    GPURenderPipeline: gpu.GPURenderPipeline,
    GPUSampler: gpu.GPUSampler,
    GPUShaderModule: gpu.GPUShaderModule,
    GPUShaderStage: gpu.GPUShaderStage,
    GPUSubgroupMatrixConfig: gpu.GPUSubgroupMatrixConfig,
    GPUSupportedFeatures: gpu.GPUSupportedFeatures,
    GPUSupportedLimits: gpu.GPUSupportedLimits,
    GPUTexture: gpu.GPUTexture,
    GPUTextureUsage: gpu.GPUTextureUsage,
    GPUTextureView: gpu.GPUTextureView,
    GPUUncapturedErrorEvent: gpu.GPUUncapturedErrorEvent,
    GPUValidationError: gpu.GPUValidationError,
    WGSLLanguageFeatures: gpu.WGSLLanguageFeatures,
  });
  // A recording has to see each pipeline, in the order in which the page makes them.
  if (!options.shaders?.record && !options.recordPipelines) installAsyncPipelines();
  patchWgpuBun(
    options.drawing,
    (error) => report(error),
    (device, message) => {
      const pages = device === host.device;
      if (pages) fail(message);
      return pages;
    },
  );
  setMeasurements(() => options.drawing("text.json"));
  const saveShaders = shaders && options.shaders?.record ? recordShaders() : undefined;
  const pipelines = options.recordPipelines ? recordPipelines(options.recordPipelines) : undefined;
  const trace = options.trace ? new Trace() : undefined;
  if (trace) traceGpu(trace);
  const times = options.times ? new FrameTimes() : undefined;
  times?.watch(host.gpu as unknown as GPU);

  let rendered = false;
  let animating = false;
  let prepared: { time: number; layers: number } | undefined;
  const overlap = { recorded: 0, replaced: 0 };
  const scale = () => host.metrics.pixelWidth / host.metrics.width;
  // Texture sources stay detached. Check only connected 2D canvases, after layout.
  let drawings: Set<CanvasElement> | undefined = new Set();
  const watchDrawing = (canvas: CanvasElement) => drawings?.add(canvas);
  const document = new DomDocument(
    html,
    { pixelWidth: host.metrics.pixelWidth, pixelHeight: host.metrics.pixelHeight, scale: scale() },
    (owner, handle, tag) =>
      tag === "canvas"
        ? new CanvasElement(owner, handle, windowContext, watchDrawing)
        : tag === "img"
          ? new ImageElement(owner, handle)
          : tag === "audio"
            ? new AudioElement(owner, handle)
            : new DomElement(owner, handle),
    options.dev?.documentUrl ?? options.baseUrl,
  );
  document.inlineImages = !!options.dev;
  // A dev server must still show edits to images and fonts immediately.
  document.files = new FileCache(options.dev ? undefined : options.cache);
  // Before the page's scripts and its first frame, which can ask for the system's colors.
  if (!offscreen && host.window.state.dark) {
    document.dark = true;
    document.resize(host.metrics.pixelWidth, host.metrics.pixelHeight, scale());
  }

  let presenting: CanvasElement | undefined;
  let warnedCanvasLimit = false;
  type Surface = Parameters<typeof host.context.configure>[0];
  let surface: Surface | undefined;
  // The page draws to a texture until its first frames are done.
  let onscreen = false;
  let spare: GPUTexture | undefined;
  /** The window's picture while there is no window to show it, for a canvas of another size. */
  let composed: GPUTexture | undefined;
  /** Whether the page drew this frame straight into the window. */
  let direct = false;
  /** The canvas's last picture, for a change of the document while the page draws nothing. */
  let kept: GPUTexture | undefined;
  /** A device of the host. It draws the document until the page's canvas has a picture. */
  let own: NativeDevice | undefined;
  let leaving = false;
  const textureOf = (old: GPUTexture | undefined, width: number, height: number) => {
    if (old?.width === width && old.height === height) return old;
    old?.destroy();
    return ((own ?? host.device) as unknown as GPUDevice).createTexture({
      size: { width, height },
      format: host.gpu.getPreferredCanvasFormat() as GPUTextureFormat,
      usage:
        globals.GPUTextureUsage.RENDER_ATTACHMENT |
        globals.GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.COPY_DST |
        globals.GPUTextureUsage.TEXTURE_BINDING,
    });
  };
  /** Where the canvas's picture goes, or undefined for the whole window. */
  let box: CanvasBox | undefined;
  /** The box can only change with the document. */
  const locate = () => {
    const { pixelWidth, pixelHeight } = host.metrics;
    box = presenting && canvasBox(presenting, { width: pixelWidth, height: pixelHeight }, scale());
    document.hole(box?.hole);
  };
  const background = () => pageColor(document);
  function windowContext(canvas: CanvasElement) {
    if (presenting && presenting !== canvas) {
      if (!warnedCanvasLimit) {
        warnedCanvasLimit = true;
        console.warn("Hylo presents one WebGPU canvas per window. Draw to the existing canvas.");
      }
      throw new Error("The window presents one WebGPU canvas");
    }
    presenting = canvas;
    document.cutout(canvas);
    return {
      canvas,
      // Nothing is painted behind the window, so its surface is always opaque.
      configure(configuration: { usage?: number }) {
        surface = {
          ...(configuration as Surface),
          usage:
            (configuration.usage ?? globals.GPUTextureUsage.RENDER_ATTACHMENT) |
            // The document can blur the frame behind it.
            globals.GPUTextureUsage.COPY_SRC,
          alphaMode: "opaque",
        };
        if (onscreen && !own) host.context.configure(surface);
      },
      unconfigure() {
        surface = undefined;
        if (onscreen && !own) host.context.unconfigure();
      },
      getCurrentTexture() {
        // A game often updates the document before it starts encoding draws.
        // Replay its image-free patch while that work runs. Never fire observers
        // or submit GPU work from here, or carry a candidate across page tasks.
        if (animating && !rendered && !own && !unseen && overlay?.canPrepare) {
          const time = performance.now();
          const layers = document.preparePaint(time);
          prepared = { time, layers };
          frames.paint += performance.now() - time;
        }
        rendered = true;
        // A game can draw fewer pixels than the window has, or more. The window
        // can also have no drawable, as after its first configuration. The page
        // then draws to a texture of its own size, and `present` scales it.
        const width = Math.max(1, Math.floor(canvas.width));
        const height = Math.max(1, Math.floor(canvas.height));
        const { pixelWidth, pixelHeight } = host.metrics;
        const fits = width === pixelWidth && height === pixelHeight;
        direct = onscreen && !own && fits && !box && host.context.prepareFrame();
        if (direct) return host.context.getCurrentTexture();
        // The page's own device draws to it, also while the host's shows the document.
        const shown = own;
        own = undefined;
        spare = textureOf(spare, width, height);
        own = shown;
        return spare;
      },
    };
  }

  if (trace) {
    const prepare = document.preparePaint.bind(document);
    document.preparePaint = (time) => trace.time("documentPaint", () => prepare(time));
    const paint = document.paint.bind(document);
    document.paint = (time) => trace.time("documentPaint", () => paint(time));
    const layer = document.layer.bind(document);
    document.layer = (index, pixels) => trace.time("documentPaint", () => layer(index, pixels));
  }
  const shared = times && sharedGpu();
  if (shared) {
    // The painter's own passes. While the page has no canvas, another device draws it.
    const layer = document.layer.bind(document);
    document.layer = (index, target) =>
      own || !target
        ? layer(index, target)
        : times.outside(
            "HTML paint",
            (queries, first, end) =>
              void shared.dom_time_passes(
                (queries as unknown as { handle: Handle }).handle,
                first,
                end,
              ),
            () => shared.dom_time_passes(null, 0, 0),
            () => layer(index, target),
          );
  }
  if (pipelines) {
    // Before the page hears of the press, which can make pipelines at once.
    // A press on a loading screen, before the first picture, does not count.
    const pointer = document.pointerInput.bind(document);
    document.pointerInput = (kind, fields) => {
      if (kind === "down" && overlay && !own) pipelines.pressed();
      pointer(kind, fields);
    };
    const key = document.keyInput.bind(document);
    document.keyInput = (down, fields, typed) => {
      if (down && overlay && !own) pipelines.pressed();
      key(down, fields, typed);
    };
  }
  const events = makeEventTarget((error) => report(error));
  document.report = (error) => report(error);
  host.platform.document = Object.assign(document, events) as never;
  document.bubble = (event) => {
    event.currentTarget = document;
    events.dispatchEvent(event);
    const handler = (document as unknown as Record<string, unknown>)["on" + event.type];
    if (typeof handler === "function") document.guard(() => handler.call(document, event));
    if (event.cancelBubble) return;
    event.currentTarget = host.platform.window;
    host.platform.window.dispatchEvent(event);
  };
  const canvas = host.platform.canvas;

  const local = openStorage(options.storage);
  const cookies = openCookies(options.storage?.replace(/(\.json)?$/, "-cookies.json"));
  Object.defineProperty(document, "cookie", { get: cookies.read, set: cookies.write });
  Object.defineProperty(document, "defaultView", { value: host.platform.window });
  const exit = (code: number) => {
    local.save();
    cookies.save();
    document.files.save();
    quit(code);
  };
  const screenSize = {
    get width() {
      return host.metrics.width;
    },
    get height() {
      return host.metrics.height;
    },
    get availWidth() {
      return host.metrics.width;
    },
    get availHeight() {
      return host.metrics.height;
    },
    colorDepth: 24,
    pixelDepth: 24,
    orientation: { angle: 0, type: "landscape-primary", ...makeEventTarget() },
  };
  // On a phone the keyboard makes this smaller, and the host then says so.
  const seen = () => host.metrics.visible ?? { ...host.metrics, left: 0, top: 0 };
  const visualViewport = {
    ...makeEventTarget(),
    scale: 1,
    get width() {
      return seen().width;
    },
    get height() {
      return seen().height;
    },
    get offsetLeft() {
      return seen().left;
    },
    get offsetTop() {
      return seen().top;
    },
    get pageLeft() {
      return seen().left + root().scrollLeft;
    },
    get pageTop() {
      return seen().top + root().scrollTop;
    },
  };
  const sessionStorage = openStorage().storage;
  Object.assign(sessionStorage, options.resume?.session);
  const root = () => document.documentElement;
  // `install` makes these global.
  host.platform.images = {
    Image: function (width?: number, height?: number) {
      return newImage(document, width, height);
    } as never,
    createImageBitmap: bitmapFactory(options.drawing) as never,
  };
  const DOMMatrix = matrixClass((value) => document.parseMatrix(value), DOMPoint);
  const pageApis = {
    ...nodeClasses(),
    CSS: cssFunctions(document),
    DOMRect,
    DOMRectReadOnly: DOMRect,
    DOMPoint,
    DOMPointReadOnly: DOMPoint,
    screen: screenSize,
    isSecureContext: true,
    crossOriginIsolated: false,
    origin: new URL(webPage() ?? options.baseUrl).origin,
    // The page is in no other page.
    parent: host.platform.window,
    top: host.platform.window,
    frames: host.platform.window,
    opener: null,
    closed: false,
    name: "",
    scrollX: 0,
    scrollY: 0,
    pageXOffset: 0,
    pageYOffset: 0,
    scroll: (...to: [number, number]) => root().scrollTo(...to),
    scrollTo: (...to: [number, number]) => root().scrollTo(...to),
    scrollBy: (...by: [number, number]) => root().scrollBy(...by),
    focus() {},
    blur() {},
    close: () => exit(0),
    localStorage: local.storage,
    ...(options.cache && globalThis.crypto?.subtle?.digest && {
      caches: openCacheStorage(options.cache, webPage() ?? options.baseUrl),
    }),
    sessionStorage,
    visualViewport,
    // Without the title bar, and as if the window were in the corner of the screen.
    outerWidth: host.metrics.width,
    outerHeight: host.metrics.height,
    screenX: 0,
    screenY: 0,
    screenLeft: 0,
    screenTop: 0,
    length: 0,
    frameElement: null,
    status: "",
    print() {},
    stop() {},
    moveTo() {},
    moveBy() {},
    resizeTo() {},
    resizeBy() {},
    requestIdleCallback: (callback: (deadline: object) => void) =>
      setTimeout(() => callback({ didTimeout: false, timeRemaining: () => 5 }), 1),
    cancelIdleCallback: (id: number) => clearTimeout(id),
    ...eventClasses,
    matchMedia: document.mediaQueries.match,
    MediaQueryList,
    DOMMatrix,
    DOMMatrixReadOnly: DOMMatrix,
    WebKitCSSMatrix: DOMMatrix,
    DataTransfer,
    FormData: PageFormData,
    HTMLCanvasElement: CanvasElement,
    Animation: ScriptAnimation,
    KeyframeEffect,
    HTMLImageElement: ImageElement,
    ...offscreenClasses,
    structuredClone: cloneImagesWith(globalThis.structuredClone),
    ImageBitmap,
    ImageData,
    HTMLMediaElement: AudioElement,
    HTMLAudioElement: AudioElement,
    Audio: function (url?: string) {
      return newAudio(document, url);
    },
    Option: function (...values: [string?, string?, boolean?, boolean?]) {
      return newOption(document, ...values);
    },
    MutationObserver,
    ResizeObserver,
    IntersectionObserver,
    EventSource,
    FileReader,
    XMLSerializer,
    getComputedStyle,
    getSelection: document.getSelection,
  };
  Object.assign(globalThis, pageApis);

  const frames = { count: 0, painted: 0, paint: 0, script: 0 };
  const gameTimes: number[] = [];
  const errors: string[] = [];
  let lastError: string | undefined;
  /** A game can log an error in each frame for hours, so keep only the first ones. */
  const note = (message: string) => {
    lastError = message;
    if (errors.length < 100) errors.push(message);
  };
  // Libraries such as three.js log a failure and carry on without drawing.
  const logError = console.error;
  console.error = (...values: unknown[]) => {
    // String(value) could call any method, which stops Bun from trimming.
    const message = values.map((v) => (typeof v === "string" ? v : Bun.inspect(v))).join(" ");
    // wgpu-bun announces its adapter on stderr.
    if (!message.startsWith("wgpu-bun: device on ")) note(message);
    logError(...values);
  };
  const fail = (message: string) => {
    // A loop can repeat its error in each frame. Show it once.
    if (!options.stopOnError && lastError !== message) logError(message);
    note(message);
  };
  let reporting = false;
  /** An uncaught error of the page. Its `error` listeners hear of it first. */
  const report = (error: unknown) => {
    // One of them can fail too.
    if (reporting) return fail(Bun.inspect(error));
    reporting = true;
    const message = error instanceof Error ? error.message : String(error);
    host.platform.window.dispatchEvent(makeEvent("error", { error, message }, host.platform.window));
    reporting = false;
  };
  let overlay: Overlay | undefined;
  let recorder: Recorder | undefined;
  const openOverlay = () => {
    const made = new Overlay(host.device!, host.gpu.getPreferredCanvasFormat());
    if (pipelines) made.makeAll();
    return made;
  };
  /** Whether the document was painted out of sight, so that nobody took its picture. */
  let unseen = false;
  function paint(time: number): number {
    if (unseen) document.resize(host.metrics.pixelWidth, host.metrics.pixelHeight, scale());
    unseen = false;
    return document.paint(time);
  }
  function checkDrawings() {
    if (!drawings) return;
    for (const canvas of drawings) {
      if (!canvas.isConnected) {
        drawings.delete(canvas);
        continue;
      }
      if (!canvas.hasPaint || !canvas.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
        continue;
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height || !canvas.width || !canvas.height) continue;
      if (box.right <= 0 || box.bottom <= 0 || box.left >= document.width || box.top >= document.height)
        continue;
      drawings = undefined;
      console.warn("Hylo bakes Canvas 2D for textures only. Use SVG, an image or WebGPU for visible drawings.");
      break;
    }
  }
  canvas.present = () => {
    const candidate = prepared;
    prepared = undefined;
    document.flush();
    checkSizes(document, scale());
    if (drawings?.size) checkDrawings();
    if (!rendered) return presentDocument();
    if (own) {
      rendered = false;
      if (!leaving) void leaveOwnDevice();
      return;
    }
    rendered = false;
    overlay ??= openOverlay();
    const drawable = onscreen && host.context.prepareFrame();
    type Target = ReturnType<typeof host.context.getCurrentTexture>;
    let texture = drawable ? host.context.getCurrentTexture() : (spare as unknown as Target);
    const start = performance.now();
    // Reuse the timestamp so CSS animations advance once. Changes from later
    // callbacks, decoder completions and resize still invalidate the scene.
    const time = candidate?.time ?? start;
    const updated = paint(time);
    let layers = updated || candidate?.layers || 0;
    if (layers) {
      const hadHole = !!box?.hole;
      locate();
      // The new canvas position may change the cutout in the recorded scene.
      if (hadHole || box?.hole) layers = document.preparePaint(time) || layers;
    }
    if (candidate?.layers) {
      overlap.recorded++;
      if (updated) overlap.replaced++;
    }
    let from: GPUTexture | undefined;
    if (!direct && spare) {
      const { pixelWidth, pixelHeight } = host.metrics;
      const fits = !box && spare.width === pixelWidth && spare.height === pixelHeight;
      if (!drawable && !fits)
        texture = (composed = textureOf(
          composed,
          pixelWidth,
          pixelHeight,
        )) as unknown as Target;
      if (drawable || !fits) from = spare;
    }
    if (direct) {
      kept = textureOf(kept, texture.width, texture.height);
      // The page drew over the whole window before its canvas got another box.
      if (box) from = kept;
    }
    const canvas = { from, keep: direct ? kept : undefined, box, background };
    if (overlay.draw(document, start, texture, false, layers, canvas)) frames.painted++;
    frames.paint += performance.now() - start;
    recorder?.capture(host.device!, texture);
    if (drawable) host.context.presentFrame();
    frames.count++;
  };

  /** Draw a change of the document over the canvas's last picture. */
  function presentDocument() {
    const device = own ?? host.device;
    if (leaving) return;
    if (!device || (!own && !spare && !kept)) {
      // There is nothing to show it on yet, but its animations go on, as in a browser.
      document.paint(performance.now());
      unseen = true;
      return;
    }
    overlay ??= openOverlay();
    const start = performance.now();
    const layers = paint(start);
    if (!layers) return;
    locate();
    const { pixelWidth, pixelHeight } = host.metrics;
    let drawable = onscreen && host.context.prepareFrame();
    let texture = drawable ? host.context.getCurrentTexture() : undefined;
    if (texture && (texture.width !== pixelWidth || texture.height !== pixelHeight)) {
      // It was taken before the window got another size.
      host.context.discardFrame();
      drawable = host.context.prepareFrame();
      texture = drawable ? host.context.getCurrentTexture() : undefined;
    }
    texture ??= (composed = textureOf(composed, pixelWidth, pixelHeight)) as unknown as typeof texture;
    const picture = own ? undefined : direct ? kept : spare;
    const canvas = picture && { from: picture, box, background };
    const changed = overlay.draw(document, start, texture!, !picture && pageColor(document), layers, canvas);
    if (changed) frames.painted++;
    frames.paint += performance.now() - start;
    recorder?.capture(device, texture!);
    if (drawable) host.context.presentFrame();
    frames.count++;
  }

  /** Show the document before the page's canvas has a picture. */
  async function enterOwnDevice() {
    own = await host.requestSplashDevice();
    overlay = new Overlay(own, host.gpu.getPreferredCanvasFormat());
  }
  /** The page's canvas has its first picture, so its device gets the window. */
  async function leaveOwnDevice() {
    leaving = true;
    // A frame that still waits in the queue of one device could come after the other's.
    if (onscreen) await finishPresents(own!);
    if (onscreen) host.context.unconfigure();
    composed?.destroy();
    composed = undefined;
    own!.destroy();
    own = undefined;
    overlay = undefined;
    leaving = false;
    // The next device needs every layer again.
    document.resize(host.metrics.pixelWidth, host.metrics.pixelHeight, scale());
    if (onscreen && surface) host.context.configure(surface);
  }

  type Pointer = { clientX: number; clientY: number; buttons: number };
  const scripted: { pointer?: Pointer } = {};
  if (play) {
    host.optional.input!.pointer = pointerFromState(
      () => scripted.pointer ?? { clientX: 0, clientY: 0, buttons: 0 },
    );
  }
  if (!offscreen)
    document.shell = {
      setFullscreen: (on) => host.window.setFullscreen(on),
      lockPointer: (on) => host.window.lockPointer(on),
      chooseFiles({ types, many, folder }) {
        host.window.chooseFiles(types, many, folder);
        return new Promise((resolve) => {
          chosen?.([]);
          chosen = (paths) => resolve(filesAt(paths, folder));
        });
      },
    };
  /** Gets the files from the dialog that is open. */
  let chosen: ((paths: string[]) => void) | undefined;
  // To look for gamepads takes time, so it waits until the page wants them.
  const { window: pageWindow } = host.platform;
  const listen = pageWindow.addEventListener;
  pageWindow.addEventListener = (type, ...rest) => {
    if (type.startsWith("gamepad")) (host.optional.input!.gamepad as Gamepads).start();
    listen(type, ...rest);
  };
  let wasFullscreen = false;
  /** Tell the page when the player leaves the window or comes back. */
  const watchWindow = () => {
    if (offscreen) return;
    const { hidden, focused, fullscreen, dark = false } = host.window.state;
    if (dark !== document.dark) {
      document.dark = dark;
      document.resize(host.metrics.pixelWidth, host.metrics.pixelHeight, scale());
    }
    const paths = chosen && host.window.chosenFiles();
    if (paths) {
      chosen!(paths);
      chosen = undefined;
    }
    for (const { kind, x: clientX, y: clientY, files } of host.window.drops())
      document.dragInput(kind, { clientX, clientY }, filesAt(files));
    const title = document.takeTitle();
    if (title) host.window.setTitle(title);
    if (hidden !== document.hidden) {
      document.hidden = hidden;
      document.notify("visibilitychange");
    }
    if (focused !== document.focused) {
      document.windowFocused(focused);
      pageWindow.dispatchEvent(makeEvent(focused ? "focus" : "blur", {}, pageWindow));
    }
    // The system has its own ways to leave fullscreen.
    if (wasFullscreen && !fullscreen) void document.showFullscreen(null);
    wasFullscreen = fullscreen;
    cursors.show(document.cursor);
  };
  const cursors = new Cursors(host.window);
  const input = host.optional.input!;
  input.pointer = documentPointer(document, input.pointer!);
  // A run without a window leaves the player's clipboard alone.
  let copied = "";
  const clipboard = {
    get text() {
      return offscreen ? copied : host.window.clipboard;
    },
    set text(value) {
      if (offscreen) copied = value;
      else host.window.clipboard = value;
    },
  };
  input.keyboard = documentKeyboard(document, host.window, clipboard);
  Object.assign(host.platform.navigator, navigatorFields(), {
    userActivation: {
      get isActive() {
        return document.isActivated;
      },
    },
    sendBeacon(url: string, body: BodyInit | null = null) {
      void fetch(url, { method: "POST", body, keepalive: true }).catch(() => {});
      return true;
    },
    clipboard: {
      readText: async () => clipboard.text,
      writeText: async (value: string) => void (clipboard.text = String(value)),
    },
  });
  const Audio = audio.AudioContext as new (...args: unknown[]) => { resume(): Promise<void> };
  // It runs in real time without a sound device.
  class SilentAudio extends Audio {
    constructor(...[settings]: unknown[]) {
      super({ ...(settings as object), sinkId: { type: "none" } });
    }
  }
  const Context: typeof Audio = offscreen ? SilentAudio : Audio;
  class TracedAudio extends Context {
    constructor(...args: unknown[]) {
      const start = performance.now();
      super(...args);
      trace!.spans.push({ frame: trace!.frame, name: "audioStart", ms: performance.now() - start });
    }
    override resume() {
      return trace!.time("audioResume", () => super.resume());
    }
  }
  setAudioContext(trace ? TracedAudio : Context);
  supportMediaElements(audio.AudioContext as unknown as { prototype: object });
  // A script can wait for a frame before it ends, or for the whole game.
  let loaded = false;
  const { raf } = host.platform;
  const drain = raf.drain;
  raf.drain = (time) => {
    animating = true;
    try {
      drain(time);
    } finally {
      animating = false;
    }
  };
  const requestFrame = raf.requestAnimationFrame;
  const frameAsked = new Promise<void>((resolve) => {
    raf.requestAnimationFrame = (callback) => {
      resolve();
      return requestFrame(callback);
    };
  });
  const session = install(host.platform, {
    ...host.optional,
    audio: { ...audio, AudioContext: trace ? TracedAudio : Context },
    baseUrl: options.baseUrl,
    ...(webPage() && {
      resolve: (address: string) => sourceOf(address, options.baseUrl, options.baseUrl),
    }),
  });
  // The build names the app's own files from here, as the page's address is another one.
  if (webPage()) Object.assign(globalThis, { hyloFiles: options.baseUrl });
  const send = (type: string, fields: object) =>
    void host.platform.window.dispatchEvent(Object.assign(new Event(type), fields) as never);
  const navigation = createNavigation(options.resume?.href ?? webPage() ?? options.baseUrl, {
    send,
    scroll(id) {
      const named = () => document.querySelectorAll("a[name]").find((link) => link.name === id);
      const target = id && (document.getElementById(id) ?? named());
      if (target) target.scrollIntoView();
      else if (!id || id === "top") root().scrollTo(0, 0);
    },
    open(url) {
      // As in browsers, a script cannot open pages by itself.
      if (!document.takeActivation())
        console.warn(`The page may open ${url} only when the player presses something`);
      else if (offscreen) console.info(`The page opens ${url}`);
      else host.window.openUrl(url);
    },
    load(href) {
      if (options.dev) options.dev.reload();
      else if (options.restart) {
        const resume: Resume = { href, session: { ...(sessionStorage as object) } };
        host.window.startProgram(...options.restart, "--hylo-resume=" + JSON.stringify(resume));
        exit(0);
      } else console.info(`The page loads itself again as ${href}`);
    },
  });
  const { location, history, open } = navigation;
  document.follow = (link) => {
    if (link.hasAttribute("download")) console.warn("The app cannot save the file of a link");
    else navigation.go(link.href);
  };
  document.go = (url) => navigation.go(url);
  Object.assign(globalThis, { location, history, open });
  // Code can also hold the window in a variable.
  Object.assign(host.platform.window, pageApis, { history, open });
  Object.defineProperty(host.platform.window, "crypto", {
    value: globalThis.crypto,
    enumerable: true,
    configurable: true,
  });
  Object.defineProperty(host.platform.window, "location", {
    get: () => location,
    set: (to: unknown) => navigation.go(to),
    configurable: true,
  });
  const scrolled = () => {
    const { scrollLeft, scrollTop } = root();
    const now = { scrollX: scrollLeft, scrollY: scrollTop, pageXOffset: scrollLeft, pageYOffset: scrollTop };
    Object.assign(globalThis, now);
    Object.assign(host.platform.window, now);
  };
  addEventListener("scroll", scrolled);
  addEventListener("resize", () => {
    document.resize(host.metrics.pixelWidth, host.metrics.pixelHeight, scale());
    const size = { outerWidth: host.metrics.width, outerHeight: host.metrics.height };
    Object.assign(globalThis, size);
    Object.assign(host.platform.window, size);
    visualViewport.dispatchEvent(makeEvent("resize", {}, visualViewport as never));
  });
  addEventListener("error", (event) => {
    const { error, message } = event as ErrorEvent;
    fail(error instanceof Error ? Bun.inspect(error) : String(message));
  });

  let splash: Awaited<ReturnType<typeof openSplash>> | undefined;
  let splashReport: SplashReport | undefined;
  let loading = false;
  let ticking: Promise<void> | undefined;
  /** Show the splash page until `run` has the page's first frames. */
  async function showSplash() {
    if (!options.precache && !options.splash) return;
    splash = await openSplash(host, {
      html: options.splash ?? "",
      title: options.title,
      ...(options.precache && { recording: options.precache }),
      offscreen: offscreen || !options.splash,
    });
    loading = true;
    // The page's code can wait for files or the GPU as it loads. Draw meanwhile.
    ticking = (async () => {
      while (loading) {
        // The player closed the window.
        if (!host.pump()) exit(0);
        await splash!.tick();
      }
    })();
    await splash.work;
  }

  /**
   * Run one frame as a task of its own. A browser never starts a frame between two promise
   * callbacks, and three.js relies on that while it compiles materials.
   */
  function frame<T>(wait: number, work: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
      const start = () => {
        try {
          resolve(work());
        } catch (error) {
          reject(error);
        }
      };
      if (wait > 1) setTimeout(start, wait);
      else setImmediate(start);
    });
  }

  /** Run the page out of sight until it draws smoothly. Then put it in the window. */
  async function firstFrames() {
    loading = false;
    await ticking;
    const limit = performance.now() + 30_000;
    const started = performance.now();
    let drawn = 0;
    let drawnAt = 0;
    while (performance.now() < limit) {
      // After an error, a page that has drawn nothing may never draw.
      if (errors.length && (options.stopOnError || (!drawn && performance.now() - started > 5000))) break;
      const count = frames.count;
      const { step, time } = await frame(0, () => {
        const before = performance.now();
        const step = host.step(session, before, true);
        return { step, time: performance.now() - before };
      });
      if (step === "closed") exit(0);
      if (frames.count > count) {
        drawn++;
        drawnAt = performance.now();
      }
      // Some pages draw only when something changes.
      if (drawn && performance.now() - drawnAt > 500) break;
      // As in browsers, a page can show itself before it has a canvas, as for a menu.
      const patience = loaded ? 1000 : 5000;
      if (!drawn && !surface && performance.now() - started > patience && hasContent(document)) {
        await enterOwnDevice();
        break;
      }
      // The first frames also upload textures and geometry. Give up on a page that stays slow.
      if (drawn > 1 && (time < 40 || drawn > 20)) break;
      await splash?.tick();
    }
    if (splash) {
      splash.ready();
      while (!splash.over) {
        if (!host.pump()) exit(0);
        await splash.tick();
      }
      splashReport = await splash.close();
    }
    if (offscreen) return;
    host.setVisible(true);
    onscreen = true;
    if (own)
      host.context.configure({
        device: own,
        format: host.gpu.getPreferredCanvasFormat() as "bgra8unorm",
        usage: globals.GPUTextureUsage.RENDER_ATTACHMENT | globals.GPUTextureUsage.COPY_SRC,
      });
    else if (surface) host.context.configure(surface);
    // The window has no picture yet, and the page may not draw another.
    document.resize(host.metrics.pixelWidth, host.metrics.pixelHeight, scale());
  }

  /** Run the page's scripts in order, and its frames once a script asks for one. */
  async function run(scripts: (() => Promise<unknown>)[]) {
    let running = false;
    const loading = (async () => {
      for (const script of scripts)
        try {
          await script();
        } catch (error) {
          if (options.stopOnError && !running) throw error;
          // As in browsers, the next script still runs.
          fail(Bun.inspect(error));
        }
      loaded = true;
    })();
    await Promise.race([loading, frameAsked]);
    running = true;
    // Finding an element of the page starts its sound.
    document.query("audio[autoplay]");
    await firstFrames();
    Object.assign(frames, { count: 0, painted: 0, paint: 0, script: 0 });
    recorder = options.createRecorder?.(host.metrics);

    const started = performance.now();
    let done = false;
    const scripting = createScriptApi({
      document: document as unknown as Document,
      key: (scancode, down) => host.pushKey(scancode, down),
      type: (text) => document.textInput(text),
      point: (clientX, clientY, buttons) => void (scripted.pointer = { clientX, clientY, buttons }),
      pipelines: () => pipelines?.counts().pipelines ?? 0,
    });
    const script = play?.(scripting.api)
      .then(
        (result: unknown) => console.log("script:", JSON.stringify(result)),
        (error: unknown) => errors.push(Bun.inspect(error)),
      )
      .finally(() => (done = true));

    trace?.start();
    times?.reset();
    let saved = started;
    let wait = 0;
    let due = started;
    while (!done && performance.now() - started < seconds * 1000) {
      if (errors.length && options.stopOnError) break;
      const { before, step, time, paint } = await frame(wait, () => {
        const before = performance.now();
        const paintBefore = frames.paint;
        const step = host.step(session, before);
        if (step !== "closed") watchWindow();
        return { before, step, time: performance.now() - before, paint: frames.paint - paintBefore };
      });
      if (step === "closed") break;
      frames.script += time;
      gameTimes.push(time - paint);
      trace?.endFrame(time);
      times?.frame(performance.now(), time);
      if (pipelines && before - saved > 2000) {
        saved = before;
        pipelines.save();
      }
      await recorder?.settle();
      // Presentation waits for the display. Off screen or behind another window, pace at 60 Hz.
      // Count from the time that the frame was due, so that late timers do not add up.
      if (offscreen || step === "skipped") {
        const now = performance.now();
        due = Math.max(due + 1000 / 60, now);
        wait = due - now;
      } else {
        due = before;
        wait = 0;
      }
    }
    void script;
    const elapsed = (performance.now() - started) / 1000;
    pipelines?.save();
    let replayed: { pipelines: number; failures: string[] } | undefined;
    if (options.replay) {
      if (!host.device) errors.push("The page made no GPU device for the recorded pipelines");
      else
        replayed = {
          pipelines: Object.keys(options.replay.pipelines).length,
          failures: await replayPipelines(host.device as unknown as GPUDevice, options.replay),
        };
    }
    if (saveShaders) {
      if (!shaders!.save()) errors.push("The shaders could not be saved");
      saveShaders(options.shaders!.directory);
    }
    await recorder?.finish();
    gameTimes.sort((a, b) => a - b);
    const gameTime = (rank: number) =>
      +(gameTimes[Math.floor(gameTimes.length * rank)] ?? 0).toFixed(2);
    const report = {
      target:
        (offscreen ? "texture " : "window ") +
        host.metrics.pixelWidth +
        "x" +
        host.metrics.pixelHeight,
      seconds: +elapsed.toFixed(1),
      presented: frames.count,
      fps: +(frames.count / elapsed).toFixed(1),
      documentPaints: frames.painted,
      ...(overlap.recorded && { overlap }),
      paintMs: +(frames.paint / frames.count).toFixed(2),
      frameMs: +(frames.script / frames.count).toFixed(2),
      // Frame time without the document paint.
      gameMs: {
        median: gameTime(0.5),
        p95: gameTime(0.95),
        p99: gameTime(0.99),
        max: gameTimes.at(-1),
      },
      rssMb: Math.round(process.memoryUsage().rss / 1e6),
      acquisitions: host.context.acquisitions,
      errors,
      ...(shaders && { shaders: shaders.counts() }),
      ...(splashReport && { splash: splashReport }),
      ...(pipelines && { recorded: pipelines.counts() }),
      ...(scripting.steps.length && { steps: scripting.steps }),
      ...(replayed && { replayed }),
      ...(trace && { trace: trace.report() }),
      ...(times && { times: await times.report() }),
    };
    local.save();
    cookies.save();
    document.files.save();
    document.close();
    return report;
  }
  return { splash: showSplash, run };
}
