// Fills the contract of μBrowser and runs the game. The build decides which
// files #runtime and #system are; nothing here or in the game changes.
import {
  install,
  makeEventTarget,
  makeRaf,
  type CanvasModule,
  type Platform,
} from "../../../../../ubrowser/core.ts";
import { drive, name as runtime, native, net, print } from "#runtime";
import { name as system, window as options } from "#system";
import { game } from "./game.ts";
import { openWindow } from "./gpu.ts";

const FRAMES = 60;
const window = openWindow(native, options);
const { width, height, pixelWidth, pixelHeight } = window.metrics();
let frames = 0;
const canvas: CanvasModule = {
  ...makeEventTarget(),
  width: pixelWidth,
  height: pixelHeight,
  clientWidth: width,
  clientHeight: height,
  style: {},
  getContext: (type) => (type === "webgpu" ? window.context : null),
  getBoundingClientRect: () => ({
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    x: 0,
    y: 0,
  }),
  present() {
    const pixel = window.present(frames === FRAMES - 1);
    if (pixel && ++frames === FRAMES)
      print(
        `${FRAMES} frames, ${runtime} on ${system}, ${pixelWidth}x${pixelHeight}, pixel ${[...pixel].join(" ")}`,
      );
  },
};
const platform: Platform = {
  raf: makeRaf(),
  window: {
    ...makeEventTarget(),
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: pixelWidth / width,
  },
  document: {
    ...makeEventTarget(),
    body: {},
    createElement: () => canvas,
    createElementNS: () => canvas,
  },
  navigator: { userAgent: runtime, platform: system, gpu: window.gpu },
  canvas,
  images: {
    Image: Object,
    createImageBitmap: () => Promise.reject(new Error("no images")),
  } as never,
  net,
};
const session = install(platform);
game().catch((error) => print("FAILED " + error));
const stop = options.hidden ? FRAMES : Infinity;
void drive(() => {
  if (!window.pump() || frames >= stop) return false;
  session.update();
  return true;
});
