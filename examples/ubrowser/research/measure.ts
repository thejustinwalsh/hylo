// Node measurement of the μBrowser core with a headless host and real OrbitControls.
// From the Hylo root: node examples/ubrowser/research/measure.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PerspectiveCamera, REVISION } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  discover,
  gamepadPointer,
  install,
  makeEventTarget,
  makeRaf,
  mergePointerFeeds,
  override,
  pointerFromState,
  prefer,
  type GamepadLike,
  type Platform,
  type PointerEventInit,
  type PointerFeed,
  type PointerStateSnapshot,
  type UbEvent,
  type WheelEventInit,
} from "../../../packages/ubrowser/core.ts";

// Supply only the host services these experiments use. Rendering, images and network
// calls are unavailable. Two additional canvas properties support OrbitControls r184.
function headless(present: () => void = () => {}): Platform {
  const unavailable = (): never => {
    throw new Error("This host only tests input and animation.");
  };
  class Unavailable {
    constructor() {
      unavailable();
    }
    decode = unavailable;
  }
  const doc = {
    ...makeEventTarget(),
    createElement: unavailable,
    createElementNS: unavailable,
    body: {},
  };
  const canvas = {
    ...makeEventTarget(),
    width: 800,
    height: 600,
    clientWidth: 800,
    clientHeight: 600,
    style: {},
    getContext: () => null,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    }),
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture: () => false,
    ownerDocument: doc,
    getRootNode: () => doc,
    present,
  };
  return {
    raf: makeRaf(),
    window: { ...makeEventTarget(), innerWidth: 800, innerHeight: 600, devicePixelRatio: 1 },
    document: doc,
    navigator: { platform: process.platform, userAgent: process.version },
    canvas,
    images: {
      Image: class extends Unavailable {
        src = "";
        width = 0;
        height = 0;
        complete = false;
        crossOrigin = null;
        onload = null;
        onerror = null;
        addEventListener = unavailable;
        removeEventListener = unavailable;
      },
      createImageBitmap: unavailable,
    },
    net: {
      fetch: unavailable,
      TextDecoder: Unavailable,
      XMLHttpRequest: Unavailable,
      ProgressEvent: Unavailable,
    },
  };
}

function pad(axes: number[], trigger = 0): GamepadLike {
  return {
    id: "recorded standard pad",
    index: 0,
    connected: true,
    mapping: "standard",
    timestamp: 0,
    axes,
    buttons: Array.from({ length: 17 }, (_, i) => ({
      value: i === 7 ? trigger : 0,
      pressed: i === 7 && trigger > 0,
      touched: i === 7 && trigger > 0,
    })),
  };
}

// The same unmodified OrbitControls interface is driven by two host input sources.
function orbit(input: PointerFeed, drive: (step: (time: number) => void) => void) {
  const host = headless();
  const session = install(host, { input: { pointer: input } }, {});
  const camera = new PerspectiveCamera(50, 800 / 600, 1, 100);
  camera.position.set(0, 0, 10);
  const controls = new OrbitControls(camera, host.canvas as unknown as HTMLElement);
  controls.update();
  drive(session.update);
  const position = camera.position.toArray();
  const distance = camera.position.distanceTo(controls.target);
  controls.dispose();
  return { position, distance };
}

function compareOrbit() {
  let pointer = { clientX: 400, clientY: 300, buttons: 0 };
  const mouse = orbit(
    pointerFromState(() => pointer),
    (step) => {
      step(0);
      pointer.buttons = 1;
      step(16);
      pointer.clientX = 410;
      step(32);
      pointer.clientX = 420;
      step(48);
      pointer.buttons = 0;
      step(64);
    },
  );
  let pads = [pad([0, 0, 0, 0])];
  const gamepad = orbit(
    gamepadPointer(() => pads, {
      width: 800,
      height: 600,
      rotateSpeed: 10,
    }),
    (step) => {
      step(0);
      pads = [pad([0, 0, 1, 0])];
      step(16);
      step(32);
      pads = [pad([0, 0, 0, 0])];
      step(48);
    },
  );
  assert.deepEqual(mouse, gamepad);
  assert.ok(Math.abs(mouse.distance - 10) < 1e-9);
  assert.ok(Math.abs(mouse.position[0]) > 1);
  return { mouse, gamepad, horizontalDragPixels: 20 };
}

// A host gathers input once, then runs every feed and one frame of application work.
function frameOrder() {
  const trace: string[] = [];
  const host = headless(() => trace.push("present"));
  const session = install(
    host,
    {
      input: {
        pump: () => trace.push("pump"),
        pointer: { drain: () => trace.push("pointer") },
        keyboard: { drain: () => trace.push("keyboard") },
        gamepad: { drain: () => trace.push("gamepad"), snapshot: () => [] },
        resize: { drain: () => trace.push("resize") },
      },
    },
    {},
  );
  host.raf.requestAnimationFrame((time) => trace.push(`frame ${time}`));
  session.update(16);
  assert.deepEqual(trace, [
    "pump",
    "pointer",
    "keyboard",
    "gamepad",
    "resize",
    "frame 16",
    "present",
  ]);
  return trace;
}

// A polled snapshot becomes pointer and compatibility mouse events at all three targets.
function pointerDispatch() {
  const trace: string[] = [];
  const host = headless();
  const pointer: PointerStateSnapshot = { clientX: 100, clientY: 100, buttons: 0 };
  const session = install(host, { input: { pointer: pointerFromState(() => pointer) } }, {});
  for (const [name, target] of [
    ["canvas", host.canvas],
    ["document", host.document],
    ["window", host.window],
  ] as const) {
    for (const type of [
      "pointermove",
      "mousemove",
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ]) {
      target.addEventListener(type, (event) => {
        assert.equal(event.target, host.canvas);
        assert.equal((event as UbEvent & PointerEventInit).clientX, pointer.clientX);
        trace.push(`${name}:${event.type}`);
      });
    }
  }
  session.update(0);
  session.update(16);
  const idle = trace.length;
  pointer.clientX = 120;
  session.update(32);
  pointer.buttons = 1;
  session.update(48);
  pointer.buttons = 0;
  session.update(64);
  assert.equal(idle, 0);
  assert.equal(trace.length, 21);
  assert.deepEqual(
    trace,
    [
      "pointermove",
      "mousemove",
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ].flatMap((type) => ["canvas", "document", "window"].map((name) => `${name}:${type}`)),
  );
  return { idle, callbacks: trace.length, trace };
}

// Both physical mouse and synthetic pointer feeds can share the canvas.
// A physical host gets capture and release; the gamepad does not own OS capture.
function composeInputs() {
  const capture: [number, boolean][] = [];
  const trace: string[] = [];
  const host = headless();
  const pointer = { clientX: 400, clientY: 300, buttons: 0 };
  let pads = [pad([0, 0, 0, 0])];
  const input = mergePointerFeeds([
    pointerFromState(
      () => pointer,
      (id, on) => capture.push([id, on]),
    ),
    gamepadPointer(() => pads, { width: 800, height: 600, rotateSpeed: 10, zoomSpeed: 10 }),
  ]);
  const session = install(host, { input: { pointer: input } }, {});
  for (const type of ["pointerdown", "pointermove", "pointerup"]) {
    host.canvas.addEventListener(type, (event) => {
      const data = event as UbEvent & PointerEventInit;
      trace.push(
        `${type} #${data.pointerId} x=${data.clientX} button=${data.button} buttons=${data.buttons}`,
      );
    });
  }
  host.canvas.addEventListener("wheel", (event) => {
    trace.push(`wheel deltaY=${(event as UbEvent & WheelEventInit).deltaY}`);
  });
  session.update(0);
  pointer.clientX = 405;
  pads = [pad([0, 0, 1, 0])];
  session.update(16);
  pads = [pad([1, 0, 0, 0], 1)];
  session.update(32);
  pads = [];
  session.update(48);
  session.canvas.setPointerCapture(1);
  session.canvas.releasePointerCapture(1);
  assert.deepEqual(capture, [
    [1, true],
    [1, false],
  ]);
  assert.deepEqual(trace, [
    "pointermove #1 x=405 button=-1 buttons=0",
    "pointerdown #2 x=400 button=0 buttons=1",
    "pointermove #2 x=410 button=-1 buttons=1",
    "pointerup #2 x=410 button=0 buttons=0",
    "pointerdown #2 x=400 button=2 buttons=2",
    "pointermove #2 x=408 button=-1 buttons=2",
    "wheel deltaY=-10",
    "pointerup #2 x=408 button=2 buttons=0",
  ]);
  return { trace, capture };
}

// Resize notifications can be stale, so the host's actual dimensions win.
function resizeSurface() {
  const host = headless();
  const globals: Record<string, unknown> = {};
  const session = install(
    host,
    {
      input: {
        resize: { drain: (sink) => sink.resize(100, 100) },
      },
    },
    globals,
  );
  const trace: string[] = [];
  host.window.addEventListener("resize", () =>
    trace.push(`canvas ${host.canvas.width} × ${host.canvas.height}`),
  );
  host.window.innerWidth = 640;
  host.window.innerHeight = 360;
  host.window.devicePixelRatio = 2;
  session.update(16);
  assert.deepEqual(trace, ["canvas 1280 × 720"]);
  assert.deepEqual([host.canvas.clientWidth, host.canvas.clientHeight], [640, 360]);
  const window = globals.window as Platform["window"];
  assert.deepEqual([window.innerWidth, window.innerHeight, window.devicePixelRatio], [640, 360, 2]);
  return {
    staleEvent: [100, 100],
    css: [640, 360],
    dpr: globals.devicePixelRatio,
    backing: [host.canvas.width, host.canvas.height],
    trace,
  };
}

// A callback that schedules another frame or cancels a sibling keeps predictable ordering.
function frameQueue() {
  const raf = makeRaf();
  const trace: string[] = [];
  raf.requestAnimationFrame((time) => {
    trace.push(`first ${time}`);
    raf.cancelAnimationFrame(cancelled);
    raf.requestAnimationFrame((time) => trace.push(`next ${time}`));
  });
  const cancelled = raf.requestAnimationFrame(() => trace.push("cancelled"));
  raf.drain(16);
  const afterFirst = [...trace];
  raf.drain(32);
  assert.deepEqual(afterFirst, ["first 16"]);
  assert.deepEqual(trace, ["first 16", "next 32"]);
  return { afterFirst, trace };
}

// A host can reuse its existing services and decorate a method without losing a live getter.
function hostServices() {
  let width = 800;
  const log: string[] = [];
  const base = {
    get width() {
      return width;
    },
    present() {
      log.push(`present ${this.width}`);
    },
  };
  const canvas = override(base, {
    present: (next) => () => {
      log.push("before");
      next();
      log.push("after");
    },
  });
  width = 1200;
  canvas.present();
  const available = discover();
  let fallbackCalls = 0;
  const fetch = prefer(available.fetch, () => {
    fallbackCalls++;
    return async () => null;
  });
  assert.equal(fetch, globalThis.fetch);
  assert.equal(fallbackCalls, 0);
  assert.equal(canvas.width, 1200);
  assert.deepEqual(log, ["before", "present 1200", "after"]);
  return { trace: log, reusedFetch: fetch === globalThis.fetch, fallbackCalls };
}

const result = {
  node: process.version,
  three: REVISION,
  core: "packages/ubrowser/core.ts",
  coreSha256: createHash("sha256")
    .update(readFileSync(new URL("../../../packages/ubrowser/core.ts", import.meta.url)))
    .digest("hex"),
  experiments: {
    orbit: compareOrbit(),
    frame: frameOrder(),
    pointer: pointerDispatch(),
    inputs: composeInputs(),
    resize: resizeSurface(),
    queue: frameQueue(),
    services: hostServices(),
  },
};
console.log(JSON.stringify(result, null, 2));
