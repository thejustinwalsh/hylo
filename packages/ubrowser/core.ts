// μBrowser supplies the browser interfaces a 3D application uses on a host.
// Compose a Platform from host modules, wrap individual methods with override(),
// then call install() with the globals to expose. The host calls update() once
// per frame to dispatch input, drain animation callbacks and present the canvas.

export type Globals = Record<string, unknown>;
export type FrameCallback = (t: number) => void;
export type Listener = (ev?: unknown) => void;
export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  x: number;
  y: number;
}

// Listeners receive the event fields plus the input data supplied by the host.
export interface UbEvent {
  type: string;
  target?: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}
export type EventListenerLike = (event: UbEvent) => void;

// Of the listener options, `once` and `signal` work. The others are ignored.
export interface EventDispatch {
  addEventListener(type: string, listener: EventListenerLike, options?: unknown): void;
  removeEventListener(type: string, listener: EventListenerLike, options?: unknown): void;
  dispatchEvent(event: UbEvent): boolean;
}

// An optional capture hook keeps a drag active when the pointer leaves the canvas.
export interface ElementExtras {
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
  hasPointerCapture(pointerId: number): boolean;
}

// The animation-frame queue. requestAnimationFrame/cancelAnimationFrame are the browser surface;
// drain() is the wiring the host's vsync drive calls to run the due callbacks (not a browser API).
export interface RafModule {
  requestAnimationFrame(cb: FrameCallback): number;
  cancelAnimationFrame(id: number): void;
  drain(now: number): void;
}

export interface WindowModule extends EventDispatch {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
}

export interface DocumentModule extends EventDispatch {
  createElement(tag: string): unknown;
  createElementNS(ns: string, tag: string): unknown;
  body: unknown;
}

export interface NavigatorModule {
  userAgent: string;
  platform: string;
  // A host may supply a WebGPU entry point, without importing browser or GPU types here.
  gpu?: unknown;
}

// A host maps WebGL context attributes to the supported features of its surface.
export interface WebGLContextAttributes {
  alpha?: boolean;
  depth?: boolean;
  stencil?: boolean;
  antialias?: boolean;
  premultipliedAlpha?: boolean;
  preserveDrawingBuffer?: boolean;
  powerPreference?: "default" | "high-performance" | "low-power";
  failIfMajorPerformanceCaveat?: boolean;
  desynchronized?: boolean;
  xrCompatible?: boolean;
}

// The render surface. getContext selects a context supported by the host; present() submits
// its current frame to the display. It is the
// EventTarget pointer/wheel events dispatch to, and carries the pointer-capture routing.
export interface CanvasModule extends EventDispatch, ElementExtras {
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  // Border widths, 0 for our canvas. three's TrackballControls reads clientLeft/clientTop to offset
  // pointer coordinates; absent, the math goes NaN. Optional so a minimal preset need not set them.
  clientLeft?: number;
  clientTop?: number;
  // The offset box. FlyControls._getContainerDimensions reads offsetWidth/offsetHeight (and offsetLeft/Top);
  // absent, halfWidth/halfHeight go NaN and the camera quaternion is destroyed on the first pointer move.
  offsetWidth?: number;
  offsetHeight?: number;
  offsetLeft?: number;
  offsetTop?: number;
  style: Record<string, unknown>;
  getContext(type: string, attributes?: unknown): unknown;
  getBoundingClientRect(): RectLike;
  present(): void;
}

// Hosts expose decoded image bytes for texture uploads.
export interface DecodedImage {
  width: number;
  height: number;
  data: Uint8Array; // RGBA8
}
// An HTMLImageElement-like enough for three's ImageLoader: it sets src, listens for load/error with
// addEventListener (and the onload/onerror props), and reads width/height/complete. After load, data
// holds the decoded RGBA bytes the texImage2D source path uploads.
export interface ImageElementLike extends Partial<DecodedImage> {
  src: string;
  crossOrigin: string | null;
  onload: (() => void) | null;
  onerror: ((e?: unknown) => void) | null;
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
  complete: boolean;
  width: number;
  height: number;
}
export interface ImagesModule {
  Image: new () => ImageElementLike;
  createImageBitmap(source: unknown): Promise<DecodedImage>;
}

// Hosts can provide native networking and text APIs or their own implementations.
export interface NetModule {
  fetch: (input: string, init?: unknown) => Promise<unknown>;
  TextDecoder: new (label?: string) => { decode(input?: ArrayBufferView | ArrayBuffer): string };
  XMLHttpRequest: new () => unknown;
  ProgressEvent: new (
    type: string,
    init?: { lengthComputable?: boolean; loaded?: number; total?: number },
  ) => unknown;
}

// Every host supplies these seven modules. Optional modules are passed separately.
export interface Platform {
  raf: RafModule;
  window: WindowModule;
  document: DocumentModule;
  navigator: NavigatorModule;
  canvas: CanvasModule;
  images: ImagesModule;
  net: NetModule;
}

// Optional host capabilities
export interface XmlModule {
  DOMParser: new () => { parseFromString(s: string, type: string): unknown };
}
export interface VideoModule {
  HTMLVideoElement: new () => unknown;
  VideoFrame: new () => unknown;
}
type AudioConstructor =
  | "BaseAudioContext"
  | "OfflineAudioContext"
  | "AudioBuffer"
  | "AudioListener"
  | "AudioNode"
  | "AudioScheduledSourceNode"
  | "AudioDestinationNode"
  | "AudioParam"
  | "AudioParamMap"
  | "AudioWorklet"
  | "AudioWorkletNode"
  | "PeriodicWave"
  | "ScriptProcessorNode"
  | "AnalyserNode"
  | "AudioBufferSourceNode"
  | "BiquadFilterNode"
  | "ChannelMergerNode"
  | "ChannelSplitterNode"
  | "ConstantSourceNode"
  | "ConvolverNode"
  | "DelayNode"
  | "DynamicsCompressorNode"
  | "GainNode"
  | "IIRFilterNode"
  | "MediaStreamAudioSourceNode"
  | "OscillatorNode"
  | "PannerNode"
  | "StereoPannerNode"
  | "WaveShaperNode";
export interface AudioModule {
  AudioContext: new () => unknown;
  /** Host-provided WebAudio constructors, exposed on both globalThis and window. */
  constructors?: Readonly<Partial<Record<AudioConstructor, unknown>>>;
}
// Compressed assets may use WebAssembly decoders.
export interface WasmModule {
  WebAssembly: unknown;
}
// A host emits typed input through a sink. The library determines the event name and target.
// Listeners receive the input fields and the common UbEvent methods.
export interface PointerEventInit {
  clientX: number;
  clientY: number;
  button: number; // -1 none, 0 left, 1 middle, 2 right
  buttons: number; // bitmask of held buttons
  pointerId: number;
  pointerType: "mouse" | "touch" | "pen";
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** How far the pointer moved, when the host knows. */
  movementX?: number;
  movementY?: number;
}
export interface WheelEventInit {
  clientX: number;
  clientY: number;
  deltaX: number;
  deltaY: number;
  deltaMode: number; // 0 pixel, 1 line, 2 page
}
export interface KeyEventInit {
  key: string; // "a", "ArrowUp", "Shift"
  code: string; // "KeyA", "ArrowUp"
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  repeat: boolean;
}
export interface GamepadLike {
  id: string;
  index: number;
  connected: boolean;
  buttons: { pressed: boolean; touched: boolean; value: number }[];
  axes: number[];
  mapping: string;
  timestamp: number;
}

// The sinks ubrowser hands a feed. Each method is the only event the feed can produce, typed to its
// shape; ubrowser maps it to (DOM event, target). A feed cannot pick the wrong event, shape, or target.
export interface PointerSink {
  move(e: PointerEventInit): void; // -> "pointermove" on canvas
  down(e: PointerEventInit): void; // -> "pointerdown" on canvas
  up(e: PointerEventInit): void; // -> "pointerup" on canvas
  cancel(e: PointerEventInit): void; // -> "pointercancel" on canvas
  wheel(e: WheelEventInit): void; // -> "wheel" on canvas
  leave?(): void; // The pointer left the window. Only a host with a document takes it.
}
export interface KeyboardSink {
  down(e: KeyEventInit): void; // -> "keydown" on window
  up(e: KeyEventInit): void; // -> "keyup" on window
}
export interface GamepadSink {
  connected(gamepad: GamepadLike): void; // -> "gamepadconnected" on window
  disconnected(gamepad: GamepadLike): void; // -> "gamepaddisconnected" on window
}
export interface ResizeSink {
  resize(width: number, height: number): void; // Triggers a re-read of the live viewport.
}

// Drain each host input source once per frame. A pointer feed can also route capture requests.
export interface PointerFeed {
  drain(emit: PointerSink): void;
  capture?(pointerId: number, on: boolean): void;
}
export interface KeyboardFeed {
  drain(emit: KeyboardSink): void;
}
export interface ResizeFeed {
  drain(emit: ResizeSink): void;
}
export interface GamepadFeed {
  drain(emit: GamepadSink): void;
  snapshot(): (GamepadLike | null)[]; // wired to navigator.getGamepads()
}
export interface InputModule {
  pointer?: PointerFeed;
  keyboard?: KeyboardFeed;
  gamepad?: GamepadFeed;
  resize?: ResizeFeed;
  // Optional single pump: when present, called ONCE per frame before any feed drains. Prevents the
  // per-drain poll pattern where an event arriving between two drains is deferred a frame.
  pump?: () => void;
}

export interface Optional {
  xml?: XmlModule; // Collada / SVG / X3D loaders only
  video?: VideoModule; // VideoTexture
  audio?: AudioModule; // positional audio
  wasm?: WasmModule; // Draco / Basis / Meshopt decoders
  input?: InputModule; // interactive tier: pointer / keyboard / gamepad / resize feeds
  baseUrl?: string; // document URL: fills location and resolves relative fetches
  resolve?: (address: string) => string; // where a request goes, instead of resolving it with baseUrl
}

// --- Compose + override ------------------------------------------------------------------------

// Wrap specific methods of a module with middleware. Each middleware receives `next` (the module's
// current implementation) and returns the replacement; call next or not. Non-method properties are
// overridden by spreading the module instead. Returns a new module; compose it into a Platform.
export type Middleware<F> = F extends (...a: infer A) => infer R
  ? (next: F) => (...a: A) => R
  : never;
export type Overrides<M> = { [K in keyof M]?: Middleware<M[K]> };

export function override<M extends object>(module: M, overrides: Overrides<M>): M {
  // Preserve getters such as the live viewport dimensions. Bind next to the
  // original module so a host method can use its own state.
  const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(module);
  for (const key of Reflect.ownKeys(overrides) as (keyof M)[]) {
    const mw = overrides[key];
    const current = module[key];
    if (mw && typeof current === "function") {
      descriptors[key] = {
        value: (mw as (n: unknown) => unknown)(current.bind(module)),
        enumerable: true,
        configurable: true,
        writable: true,
      };
    }
  }
  return Object.create(Object.getPrototypeOf(module), descriptors);
}

// Spread one target into each host window, document and canvas.
// With `report`, an error in a listener goes there, and the next listener runs as in a browser.
export function makeEventTarget(report?: (error: unknown) => void): EventDispatch {
  const listeners = new Map<string, Map<EventListenerLike, boolean>>();
  const target: EventDispatch = {
    addEventListener(type, listener, options) {
      const { once, signal } = ((typeof options === "object" && options) || {}) as {
        once?: boolean;
        signal?: { aborted: boolean; addEventListener(type: "abort", f: () => void): void };
      };
      if (!listener || signal?.aborted) return;
      signal?.addEventListener("abort", () => target.removeEventListener(type, listener));
      let group = listeners.get(type);
      if (!group) {
        group = new Map();
        listeners.set(type, group);
      }
      if (!group.has(listener)) group.set(listener, once === true);
    },
    removeEventListener(type, listener) {
      const group = listeners.get(type);
      if (group?.delete(listener) && group.size === 0) listeners.delete(type);
    },
    dispatchEvent(event) {
      const group = listeners.get(event.type);
      if (group) {
        // A listener can unregister another one before its turn. New listeners wait.
        const snapshot = [...group];
        for (const [listener, once] of snapshot) {
          if (!group.has(listener)) continue;
          if (once) target.removeEventListener(event.type, listener);
          try {
            if (typeof listener === "function") listener.call(event.target, event);
            else (listener as { handleEvent(event: UbEvent): void }).handleEvent(event);
          } catch (error) {
            if (!report) throw error;
            report(error);
          }
        }
      }
      return true;
    },
  };
  return target;
}

// Wrap event data (a *Init shape) into the event a listener receives: its type, target, and the no-op
// preventDefault/stopPropagation three's controls call. The input feeds emit Init; ubrowser calls this.
export function makeEvent<T extends object>(type: string, init: T, target?: unknown): T & UbEvent {
  return Object.assign({ type, target, preventDefault: () => {}, stopPropagation: () => {} }, init);
}

// --- Input synthesis helper: build a pointer feed by diffing reported state --------------------
//
// The minimal path: a source that only knows its current pointer state (position + held buttons) gets
// a lossless-enough PointerFeed for free. ubrowser diffs frame to frame and synthesizes move (position
// changed) and down/up (button bits changed). A source with real events writes the feed directly
// instead. capture is passed through if the source can route it to the OS.
export interface PointerStateSnapshot {
  clientX: number;
  clientY: number;
  buttons: number; // bitmask
  pointerId?: number;
  pointerType?: "mouse" | "touch" | "pen";
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}
// MouseEvent.buttons masks indexed by MouseEvent.button.
const buttonMasks = [1, 4, 2, 8, 16];
const buttonBit = (button: number): number => buttonMasks[button] ?? 0;

const pointerInit = (s: PointerStateSnapshot, button: number): PointerEventInit => ({
  clientX: s.clientX,
  clientY: s.clientY,
  button,
  buttons: s.buttons,
  pointerId: s.pointerId ?? 1,
  pointerType: s.pointerType ?? "mouse",
  ctrlKey: s.ctrlKey ?? false,
  shiftKey: s.shiftKey ?? false,
  altKey: s.altKey ?? false,
  metaKey: s.metaKey ?? false,
});

export function pointerFromState(
  getState: () => PointerStateSnapshot | null,
  capture?: (pointerId: number, on: boolean) => void,
): PointerFeed {
  // Hosts may return the same mutable object every frame.
  let previousX = 0;
  let previousY = 0;
  let previousButtons: number | undefined;
  return {
    ...(capture && { capture }),
    drain(emit) {
      const s = getState();
      if (!s) {
        return;
      }
      if (previousButtons !== undefined) {
        if (s.clientX !== previousX || s.clientY !== previousY) {
          emit.move(pointerInit(s, -1));
        }
        const changed = previousButtons ^ s.buttons;
        if (changed) {
          for (const [button, mask] of buttonMasks.entries()) {
            if (!(changed & mask)) continue;
            if (s.buttons & mask) emit.down(pointerInit(s, button));
            else emit.up(pointerInit(s, button));
          }
        }
      }
      previousX = s.clientX;
      previousY = s.clientY;
      previousButtons = s.buttons;
    },
  };
}

// --- Merge pointer feeds: drive one canvas from several sources --------------------------------
//
// The InputModule has one pointer slot, but a host can have several pointer sources (a mouse and a
// gamepad-as-pointer). This composes them into one feed: drain runs each in order into the same sink,
// and capture is the first source that routes it (the real mouse, typically). The order is the emit
// order, so a host puts the physical pointer first.
export function mergePointerFeeds(feeds: PointerFeed[]): PointerFeed {
  const capturer = feeds.find((f) => f.capture);
  return {
    drain(emit) {
      for (const f of feeds) {
        f.drain(emit);
      }
    },
    ...(capturer?.capture && { capture: capturer.capture.bind(capturer) }),
  };
}

// --- Gamepad as a pointer: drive mouse-only controls (OrbitControls) from the sticks -------------
//
// Map standard-layout sticks to a mouse drag for controls such as OrbitControls.
// The right stick orbits and takes precedence over the left stick, which pans.
// The triggers generate wheel events. Each drag starts at the canvas center.
export interface GamepadPointerOptions {
  width: number; // canvas size in CSS points; the synthetic cursor centers here on each drag start
  height: number;
  rotateSpeed?: number; // px/frame at full right-stick deflection (orbit drag)
  panSpeed?: number; // px/frame at full left-stick deflection (pan drag)
  zoomSpeed?: number; // wheel deltaY/frame at full trigger pull (dolly)
  deadzone?: number; // stick/trigger magnitude below which is ignored
  rotateButton?: number; // DOM button for the orbit drag (default 0, left)
  panButton?: number; // DOM button for the pan drag (default 2, right)
}
type DragMode = "rotate" | "pan" | null;
export function gamepadPointer(
  getGamepads: () => (GamepadLike | null)[],
  opts: GamepadPointerOptions,
): PointerFeed {
  const rotateSpeed = opts.rotateSpeed ?? 8;
  const panSpeed = opts.panSpeed ?? 8;
  const zoomSpeed = opts.zoomSpeed ?? 10;
  const deadzone = opts.deadzone ?? 0.15;
  const rotateButton = opts.rotateButton ?? 0;
  const panButton = opts.panButton ?? 2;

  let mode: DragMode = null;
  let x = opts.width / 2;
  let y = opts.height / 2;

  const init = (button: number): PointerEventInit => ({
    clientX: x,
    clientY: y,
    button,
    buttons:
      mode === "rotate" ? buttonBit(rotateButton) : mode === "pan" ? buttonBit(panButton) : 0,
    pointerId: 2, // distinct from the physical mouse's pointerId 1
    pointerType: "mouse", // drive the button-drag path, not the touch-gesture path
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
  });

  return {
    drain(emit) {
      const pad = getGamepads().find((p): p is GamepadLike => p !== null && p.connected);
      const lx = pad?.axes[0] ?? 0;
      const ly = pad?.axes[1] ?? 0;
      const rx = pad?.axes[2] ?? 0;
      const ry = pad?.axes[3] ?? 0;
      const rMag = Math.hypot(rx, ry);
      const lMag = Math.hypot(lx, ly);
      const desired: DragMode = !pad
        ? null
        : rMag > deadzone
          ? "rotate"
          : lMag > deadzone
            ? "pan"
            : null;

      if (desired !== mode) {
        if (mode) {
          const released = mode === "rotate" ? rotateButton : panButton;
          mode = null;
          emit.up(init(released));
        }
        if (desired) {
          x = opts.width / 2;
          y = opts.height / 2;
          mode = desired;
          emit.down(init(desired === "rotate" ? rotateButton : panButton));
        }
      }
      if (mode === "rotate") {
        x += rx * rotateSpeed;
        y += ry * rotateSpeed;
        emit.move(init(-1));
      } else if (mode === "pan") {
        x += lx * panSpeed;
        y += ly * panSpeed;
        emit.move(init(-1));
      }

      // Triggers dolly: R2 (button 7) zooms in (browser deltaY negative), L2 (button 6) zooms out.
      const r2 = pad?.buttons[7]?.value ?? 0;
      const l2 = pad?.buttons[6]?.value ?? 0;
      const z = r2 - l2;
      if (Math.abs(z) > deadzone) {
        emit.wheel({ clientX: x, clientY: y, deltaX: 0, deltaY: -z * zoomSpeed, deltaMode: 0 });
      }
    },
  };
}

// --- Discovery: auto-bind what the runtime already provides ------------------------------------
//
// Probe a globals bag for capabilities the host can use. The host still checks
// compatibility and supplies implementations for missing capabilities.
export interface Discovered {
  fetch?: NetModule["fetch"];
  TextDecoder?: NetModule["TextDecoder"];
  XMLHttpRequest?: NetModule["XMLHttpRequest"];
  ProgressEvent?: NetModule["ProgressEvent"];
  Image?: ImagesModule["Image"];
  createImageBitmap?: ImagesModule["createImageBitmap"];
  WebAssembly?: unknown;
  DOMParser?: XmlModule["DOMParser"];
  AudioContext?: AudioModule["AudioContext"];
}

export function discover(g: Globals = globalThis as Globals): Discovered {
  const keys = [
    "fetch",
    "TextDecoder",
    "XMLHttpRequest",
    "ProgressEvent",
    "Image",
    "createImageBitmap",
    "WebAssembly",
    "DOMParser",
    "AudioContext",
  ] as const;
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const value = g[k];
    if (value !== undefined) {
      out[k] = value;
    }
  }
  return out as Discovered;
}

// Build the fallback only if the host lacks the capability.
export function prefer<T>(discovered: T | undefined, fallback: () => T): T {
  return discovered ?? fallback();
}

// Fail during host setup if a required capability is absent.
export function required<T>(discovered: T | undefined, name: string): T {
  if (discovered === undefined) {
    throw new Error(
      `ubrowser: this preset requires the runtime to provide ${name}; none was discovered`,
    );
  }
  return discovered;
}

// --- Install + the drive (with the manual update escape hatch) ---------------------------------

export interface Session {
  canvas: CanvasModule;
  // Dispatch input, drain callbacks with one timestamp and present the frame.
  update(now?: number): void;
}

// Core compiles without DOM types. Every WinterTC runtime provides URL.
type Location = Record<
  "href" | "protocol" | "host" | "hostname" | "port" | "pathname" | "search" | "hash" | "origin",
  string
>;
declare const URL: new (url: string, base?: Location) => Location;

// Each name is written out. A bundler has to keep every runtime API when names
// that it cannot see are copied to the global object.
function installAudio(g: Globals, from: NonNullable<AudioModule["constructors"]>): void {
  if (from.BaseAudioContext) g.BaseAudioContext = from.BaseAudioContext;
  if (from.OfflineAudioContext) g.OfflineAudioContext = from.OfflineAudioContext;
  if (from.AudioBuffer) g.AudioBuffer = from.AudioBuffer;
  if (from.AudioListener) g.AudioListener = from.AudioListener;
  if (from.AudioNode) g.AudioNode = from.AudioNode;
  if (from.AudioScheduledSourceNode) g.AudioScheduledSourceNode = from.AudioScheduledSourceNode;
  if (from.AudioDestinationNode) g.AudioDestinationNode = from.AudioDestinationNode;
  if (from.AudioParam) g.AudioParam = from.AudioParam;
  if (from.AudioParamMap) g.AudioParamMap = from.AudioParamMap;
  if (from.AudioWorklet) g.AudioWorklet = from.AudioWorklet;
  if (from.AudioWorkletNode) g.AudioWorkletNode = from.AudioWorkletNode;
  if (from.PeriodicWave) g.PeriodicWave = from.PeriodicWave;
  if (from.ScriptProcessorNode) g.ScriptProcessorNode = from.ScriptProcessorNode;
  if (from.AnalyserNode) g.AnalyserNode = from.AnalyserNode;
  if (from.AudioBufferSourceNode) g.AudioBufferSourceNode = from.AudioBufferSourceNode;
  if (from.BiquadFilterNode) g.BiquadFilterNode = from.BiquadFilterNode;
  if (from.ChannelMergerNode) g.ChannelMergerNode = from.ChannelMergerNode;
  if (from.ChannelSplitterNode) g.ChannelSplitterNode = from.ChannelSplitterNode;
  if (from.ConstantSourceNode) g.ConstantSourceNode = from.ConstantSourceNode;
  if (from.ConvolverNode) g.ConvolverNode = from.ConvolverNode;
  if (from.DelayNode) g.DelayNode = from.DelayNode;
  if (from.DynamicsCompressorNode) g.DynamicsCompressorNode = from.DynamicsCompressorNode;
  if (from.GainNode) g.GainNode = from.GainNode;
  if (from.IIRFilterNode) g.IIRFilterNode = from.IIRFilterNode;
  if (from.MediaStreamAudioSourceNode)
    g.MediaStreamAudioSourceNode = from.MediaStreamAudioSourceNode;
  if (from.OscillatorNode) g.OscillatorNode = from.OscillatorNode;
  if (from.PannerNode) g.PannerNode = from.PannerNode;
  if (from.StereoPannerNode) g.StereoPannerNode = from.StereoPannerNode;
  if (from.WaveShaperNode) g.WaveShaperNode = from.WaveShaperNode;
}

/** What install reads from the runtime, by name so that a bundler can see it. */
interface Runtime {
  readonly navigator?: Record<
    "userAgent" | "language" | "languages" | "hardwareConcurrency" | "onLine" | "gpu",
    unknown
  >;
  readonly performance?: { now(): number };
  readonly AudioContext?: unknown;
}

export function install(
  platform: Platform,
  optional: Optional = {},
  g: Globals = globalThis as Globals,
): Session {
  // `window` is the host's object with every installed API on it. The global
  // object is never stored or passed as a value: a bundler can then see which
  // runtime APIs the program uses and remove the rest.
  const hostWindow = platform.window as unknown as Globals;
  const runtime = g as Runtime;
  // Runtimes keep these fields on the prototype, so copy them by name.
  const { userAgent, language, languages, hardwareConcurrency, onLine, gpu } =
    runtime.navigator ?? {};
  const navigator: Globals = {
    ...Object.fromEntries(
      Object.entries({ userAgent, language, languages, hardwareConcurrency, onLine, gpu }).filter(
        ([, value]) => value !== undefined,
      ),
    ),
    ...platform.navigator,
  };
  const { window } = platform;
  Object.assign(g, {
    addEventListener: window.addEventListener,
    removeEventListener: window.removeEventListener,
    dispatchEvent: window.dispatchEvent,
  });
  // Plain values, refreshed before each frame. An accessor would receive the
  // global object as `this`, and a bundler then has to keep every runtime API.
  const syncMetrics = (): void => {
    g.innerWidth = window.innerWidth;
    g.innerHeight = window.innerHeight;
    g.devicePixelRatio = window.devicePixelRatio;
  };
  syncMetrics();
  // Older audio code reads the prefixed constructor.
  const AudioContext = optional.audio?.AudioContext ?? runtime.AudioContext;
  const { fetch } = platform.net;
  // The location stub accepts assignments without navigating.
  const base = optional.baseUrl === undefined ? undefined : new URL(optional.baseUrl);
  // In an app the page is a file, and a path from the root starts at its folder.
  const resolve = (input: unknown): unknown => {
    if (optional.resolve && (typeof input === "string" || input instanceof URL))
      return optional.resolve(String(input));
    if (base === undefined || typeof input !== "string") return input;
    const inApp = base.protocol === "file:" && /^\/(?!\/)/.test(input);
    return new URL(inApp ? "." + input : input, base).href;
  };
  const NativeRequest = g.Request as (new (input: unknown, init?: unknown) => object) | undefined;
  const apis: Globals = {
    window: hostWindow,
    self: hostWindow,
    document: platform.document,
    location: {
      href: base?.href ?? "about:blank",
      protocol: base?.protocol ?? "about:",
      host: base?.host ?? "",
      hostname: base?.hostname ?? "",
      port: base?.port ?? "",
      pathname: base?.pathname ?? "blank",
      search: base?.search ?? "",
      hash: base?.hash ?? "",
      origin: base?.origin ?? "null",
      assign: (): void => {},
      replace: (): void => {},
      reload: (): void => {},
      toString: (): string => base?.href ?? "about:blank",
    },
    requestAnimationFrame: platform.raf.requestAnimationFrame,
    cancelAnimationFrame: platform.raf.cancelAnimationFrame,
    reportError: (error: unknown): void => {
      const message = error instanceof Error ? error.message : String(error);
      platform.window.dispatchEvent(makeEvent("error", { error, message }, platform.window));
    },
    Image: platform.images.Image,
    createImageBitmap: platform.images.createImageBitmap,
    fetch: base ? (input: unknown, init?: unknown) => fetch(resolve(input) as string, init) : fetch,
    ...(base &&
      NativeRequest && {
        Request: class Request extends NativeRequest {
          constructor(input: unknown, init?: unknown) {
            super(resolve(input), init);
          }
        },
      }),
    TextDecoder: platform.net.TextDecoder,
    XMLHttpRequest: platform.net.XMLHttpRequest,
    ProgressEvent: platform.net.ProgressEvent,
    ...(optional.xml && { DOMParser: optional.xml.DOMParser }),
    ...(optional.video && {
      HTMLVideoElement: optional.video.HTMLVideoElement,
      VideoFrame: optional.video.VideoFrame,
    }),
    ...(AudioContext ? { AudioContext, webkitAudioContext: AudioContext } : {}),
    ...(optional.wasm && { WebAssembly: optional.wasm.WebAssembly }),
  };
  Object.assign(g, apis);
  if (optional.audio?.constructors) installAudio(g, optional.audio.constructors);
  // Some runtimes define navigator without a setter.
  Object.defineProperty(g, "navigator", {
    configurable: true,
    enumerable: true,
    writable: true,
    value: navigator,
  });
  Object.assign(hostWindow, apis, optional.audio?.constructors, { navigator });
  if (runtime.performance) hostWindow.performance = runtime.performance;

  // input (optional): ubrowser owns the dispatch. Build the sinks that map each feed's typed emit to
  // (DOM event, target), route pointer capture to the OS, and wire navigator.getGamepads. pumpInput()
  // drains the present feeds each frame from update().
  const input = optional.input;
  const { window: win, document: doc, canvas } = platform;

  // Drag controls can listen on the document. Bubble to each ancestor with the canvas as target.
  const bubblePointer = (type: string, e: object): void => {
    // Controls use both page and client coordinates. This surface has no scroll offset.
    const c = e as { clientX?: number; clientY?: number };
    const ev = makeEvent(
      type,
      { ...e, pageX: c.clientX, pageY: c.clientY, offsetX: c.clientX, offsetY: c.clientY },
      canvas,
    );
    canvas.dispatchEvent(ev);
    doc.dispatchEvent(ev);
    win.dispatchEvent(ev);
  };
  // Emit mouse compatibility events for controls listening to legacy input.
  const pointerSink: PointerSink = {
    move: (e) => {
      bubblePointer("pointermove", e);
      bubblePointer("mousemove", e);
    },
    down: (e) => {
      bubblePointer("pointerdown", e);
      bubblePointer("mousedown", e);
    },
    up: (e) => {
      bubblePointer("pointerup", e);
      bubblePointer("mouseup", e);
      bubblePointer("click", e);
    },
    cancel: (e) => bubblePointer("pointercancel", e),
    wheel: (e) => bubblePointer("wheel", e),
  };
  const keyboardSink: KeyboardSink = {
    down: (e) => win.dispatchEvent(makeEvent("keydown", e, win)),
    up: (e) => win.dispatchEvent(makeEvent("keyup", e, win)),
  };
  const gamepadSink: GamepadSink = {
    connected: (gp) => win.dispatchEvent(makeEvent("gamepadconnected", { gamepad: gp }, win)),
    disconnected: (gp) => win.dispatchEvent(makeEvent("gamepaddisconnected", { gamepad: gp }, win)),
  };
  const resizeSink: ResizeSink = {
    // A resize notification can be stale. Sample live dimensions before dispatch.
    resize: () => {
      const { innerWidth, innerHeight, devicePixelRatio } = win;
      canvas.width = Math.max(1, Math.round(innerWidth * devicePixelRatio));
      canvas.height = Math.max(1, Math.round(innerHeight * devicePixelRatio));
      canvas.clientWidth = innerWidth;
      canvas.clientHeight = innerHeight;
      win.dispatchEvent(makeEvent("resize", {}, win));
    },
  };

  // Route capture through the host when provided.
  const capture = input?.pointer?.capture?.bind(input.pointer);
  if (capture) {
    canvas.setPointerCapture = (id) => capture(id, true);
    canvas.releasePointerCapture = (id) => capture(id, false);
  }
  if (input?.gamepad) {
    const gp = input.gamepad;
    navigator.getGamepads = () => gp.snapshot();
  }
  const pumpInput = (): void => {
    input?.pump?.(); // fill all queues once before any feed drains (prevents per-drain re-poll lag)
    syncMetrics(); // resize listeners and the frame read the new size
    input?.pointer?.drain(pointerSink);
    input?.keyboard?.drain(keyboardSink);
    input?.gamepad?.drain(gamepadSink);
    input?.resize?.drain(resizeSink);
  };

  // The clock for rAF timestamps. performance is WinterCG (the runtime ships it, or a preset wires
  // it); core stays environment-agnostic and never reaches for a runtime-specific clock. If a
  // bespoke runtime lacks performance, the host passes an explicit timestamp to update().
  // The frame loop outlives install, so it keeps the clock and not the global object.
  const clock = runtime.performance;
  const clockNow = (): number => clock?.now() ?? 0;

  return {
    canvas: platform.canvas,
    update(t = clockNow()): void {
      pumpInput(); // drain the host's input into the targets before the frame renders
      platform.raf.drain(t);
      platform.canvas.present();
    },
  };
}

// The default, host-agnostic rAF queue. A preset uses this and the host's vsync drains it.
// requestAnimationFrame returns a stable id so cancelAnimationFrame can drop a pending callback
// (three.js cancels its loop id on dispose). drain() snapshots the queue first, so a callback that
// re-queues itself (the render loop) lands in the next frame, not this drain.
// With `report`, an error in a callback goes there, and the others run as in a browser.
export function makeRaf(report?: (error: unknown) => void): RafModule {
  let nextId = 1;
  const pending = new Map<number, FrameCallback>();
  return {
    requestAnimationFrame(cb) {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      pending.delete(id);
    },
    drain(now) {
      // Snapshot the ids. Earlier callbacks can still cancel a later one.
      const due = [...pending.keys()];
      for (const id of due) {
        const cb = pending.get(id);
        pending.delete(id);
        try {
          cb?.(now);
        } catch (error) {
          if (!report) throw error;
          report(error);
        }
      }
    },
  };
}
