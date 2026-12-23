// Run from the Hylo root with node examples/ubrowser/node.ts.
import assert from "node:assert/strict";
import {
  install,
  makeEventTarget,
  makeRaf,
  pointerFromState,
  type Platform,
} from "../../packages/ubrowser/core.ts";

const trace: string[] = [];
const pointer = { clientX: 0, clientY: 0, buttons: 0 };

// The host has no image decoder or network connection. Fail on accidental use.
function unavailable(): never {
  throw new Error("This example only drives input and animation frames.");
}
class Unavailable {
  decode = unavailable;
  constructor() {
    unavailable();
  }
}

const host: Platform = {
  raf: makeRaf(),
  window: { ...makeEventTarget(), innerWidth: 8, innerHeight: 8, devicePixelRatio: 1 },
  document: {
    ...makeEventTarget(),
    createElement: unavailable,
    createElementNS: unavailable,
    body: {},
  },
  navigator: { platform: process.platform, userAgent: process.version },
  canvas: {
    ...makeEventTarget(),
    width: 8,
    height: 8,
    clientWidth: 8,
    clientHeight: 8,
    style: {},
    getContext: () => null,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: 8,
      bottom: 8,
      x: 0,
      y: 0,
      width: 8,
      height: 8,
    }),
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture: () => false,
    present: () => trace.push("present"),
  },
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

const input = { pointer: pointerFromState(() => pointer) };
const session = install(host, { input }, {});
session.canvas.addEventListener("pointermove", (event) => trace.push(event.type));

// The first frame establishes the pointer baseline. Move it before the next frame.
session.update(0);
pointer.clientX = 3;
host.raf.requestAnimationFrame((time) => trace.push(`frame ${time}`));
session.update(16);

assert.deepEqual(trace, ["present", "pointermove", "frame 16", "present"]);
console.log(trace.join(" → "));
