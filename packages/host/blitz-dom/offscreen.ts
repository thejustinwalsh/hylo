// A standalone offscreen surface, independent of the window and its GPU device.
// A worker can draw pixels, or consume a decoded bitmap without copying it.
import {
  ImageBitmap,
  ImageData,
  changedBitmap,
  bytesOf,
  makeBitmap,
  movablePixels,
  pixelsOf,
  type Pixels,
  registerCanvas,
} from "./bitmaps.ts";
import type { OffscreenGPU } from "./offscreen-gpu.ts";

// Only an open page installs this. Workers have no adapter or GPU device.
let makeGPU: ((canvas: OffscreenCanvas) => OffscreenGPU) | undefined;
export function enableOffscreenGPU(create: (canvas: OffscreenCanvas) => OffscreenGPU) {
  makeGPU = create;
}
export function offscreenGPU(canvas: OffscreenCanvas) {
  return active(canvas).gpu;
}
const warned = new Set<string>();
function warn(message: string) {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(message);
}
const invalid = (message: string): never => {
  throw new DOMException(message, "InvalidStateError");
};
function dimension(value: number) {
  const n = Math.trunc(Number(value));
  if (!(n >= 0 && n <= 0xffffffff)) throw new TypeError("Invalid OffscreenCanvas dimension");
  return n;
}

interface Surface {
  width: number;
  height: number;
  detached: boolean;
  image?: Pixels;
  gpu?: OffscreenGPU;
  context?: ImageBitmapRenderingContext | OffscreenCanvasRenderingContext2D;
}
const surfaces = new WeakMap<OffscreenCanvas, Surface>();
function active(canvas: OffscreenCanvas) {
  const state = surfaces.get(canvas)!;
  if (state.detached) invalid("The OffscreenCanvas has been transferred");
  return state;
}
function blank(width: number, height: number): Pixels {
  if (width * height > 0x3fffffff) throw new RangeError("OffscreenCanvas is too large");
  return { width, height, data: new Uint8Array(width * height * 4) };
}
export function canvasPixels(canvas: OffscreenCanvas) {
  const state = active(canvas);
  if (state.gpu) {
    const message = "Use await createImageBitmap(canvas) to read an offscreen WebGPU texture.";
    warn(message);
    throw new DOMException(message, "NotSupportedError");
  }
  return (state.image ??= blank(state.width, state.height));
}

/** Only a canvas without a rendering context can move. Validate before posting,
 * and detach only once every other transfer in the same message succeeded. */
export function checkCanvas(canvas: OffscreenCanvas) {
  const state = surfaces.get(canvas)!;
  if (state.detached)
    throw new DOMException("The OffscreenCanvas has already moved", "DataCloneError");
  if (state.context || state.gpu)
    invalid("An OffscreenCanvas with a rendering context cannot move");
}
export function detachCanvas(canvas: OffscreenCanvas) {
  surfaces.set(canvas, { width: 0, height: 0, detached: true });
}
function resize(canvas: OffscreenCanvas, axis: "width" | "height", value: number) {
  const state = surfaces.get(canvas)!;
  state[axis] = dimension(value);
  state.image = undefined;
  state.gpu?.discard();
  if (state.context instanceof OffscreenCanvasRenderingContext2D) state.context.reset();
}
const key = Symbol();
export class OffscreenCanvas {
  constructor(width: number, height: number) {
    surfaces.set(this, { width: dimension(width), height: dimension(height), detached: false });
    registerCanvas(this, () => canvasPixels(this));
  }
  get width() {
    return surfaces.get(this)!.width;
  }
  set width(n: number) {
    resize(this, "width", n);
  }
  get height() {
    return surfaces.get(this)!.height;
  }
  set height(n: number) {
    resize(this, "height", n);
  }
  get [Symbol.toStringTag]() {
    return "OffscreenCanvas";
  }
  getContext(type: string) {
    const state = active(this);
    if (type === "webgpu" && !state.context) {
      if (!makeGPU) {
        warn(
          "Hylo workers cannot request a WebGPU device. Render on the page or transfer a bitmap.",
        );
        return null;
      }
      return (state.gpu ??= makeGPU(this));
    }
    if (state.gpu) return null;
    const C =
      type === "bitmaprenderer"
        ? ImageBitmapRenderingContext
        : type === "2d"
          ? OffscreenCanvasRenderingContext2D
          : null;
    if (!C) return null;
    state.context ??= new C(key, this);
    return state.context instanceof C ? state.context : null;
  }
  transferToImageBitmap() {
    const state = active(this);
    if (!state.context && !state.gpu) invalid("The OffscreenCanvas has no rendering context");
    const image = canvasPixels(this);
    state.image = undefined;
    return makeBitmap(image);
  }
}

export class ImageBitmapRenderingContext {
  constructor(
    secret: symbol,
    readonly canvas: OffscreenCanvas,
  ) {
    if (secret !== key) throw new TypeError("Illegal constructor");
  }
  get [Symbol.toStringTag]() {
    return "ImageBitmapRenderingContext";
  }
  transferFromImageBitmap(source: ImageBitmap | null) {
    const state = active(this.canvas);
    if (source === null) {
      state.image = undefined;
      return;
    }
    if (!(source instanceof ImageBitmap)) throw new TypeError("Expected an ImageBitmap");
    const image = pixelsOf(source) ?? invalid("The ImageBitmap is closed");
    state.image = movablePixels(image);
    source.close();
  }
}

function rect(x: number, y: number, w: number, h: number) {
  x = Math.trunc(x);
  y = Math.trunc(y);
  w = Math.trunc(w);
  h = Math.trunc(h);
  return { x: w < 0 ? x + w : x, y: h < 0 ? y + h : y, w: Math.abs(w), h: Math.abs(h) };
}

// Clip both ends of a raw, unscaled pixel copy. putImageData bypasses blending.
function copy(
  src: Pixels,
  dst: Pixels,
  dx: number,
  dy: number,
  area = rect(0, 0, src.width, src.height),
) {
  const left = Math.max(0, area.x, -dx),
    right = Math.min(src.width, area.x + area.w, dst.width - dx);
  const bottom = Math.min(src.height, area.y + area.h, dst.height - dy);
  if (left >= right) return;
  for (let y = Math.max(0, area.y, -dy); y < bottom; y++) {
    const row = y * src.width;
    dst.data.set(
      src.data.subarray((row + left) * 4, (row + right) * 4),
      ((y + dy) * dst.width + left + dx) * 4,
    );
  }
}

const colors: Record<string, string> = {
  transparent: "#00000000",
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  lime: "#00ff00",
  cyan: "#00ffff",
  magenta: "#ff00ff",
};
function rgba(value: string) {
  const text = value.trim().toLowerCase();
  let hex = Object.hasOwn(colors, text) ? colors[text]! : text;
  if (/^#[\da-f]{3,4}$/.test(hex)) hex = hex.replace(/[\da-f]/g, "$&$&");
  if (/^#[\da-f]{6}([\da-f]{2})?$/.test(hex))
    return [0, 2, 4, 6].map((i) => parseInt(hex.slice(i + 1, i + 3) || "ff", 16));
  const match = /^rgba?\(\s*([.\d]+)[,\s]+([.\d]+)[,\s]+([.\d]+)(?:\s*[,/]\s*([.\d]+))?\s*\)$/.exec(
    text,
  );
  if (
    match &&
    match.slice(1, 4).every((value) => Number.isFinite(Number(value))) &&
    Number.isFinite(Number(match[4] ?? 1))
  )
    return [
      ...new Uint8ClampedArray([
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        Number(match[4] ?? 1) * 255,
      ]),
    ];
}

/** Source over, with straight alpha on both sides. */
function blend(dst: Uint8Array, i: number, src: Uint8Array | number[], j: number, opacity: number) {
  const front = src[j + 3]! * opacity;
  if (!front) return;
  const back = dst[i + 3]! * (1 - front / 255),
    sum = front + back;
  for (let c = 0; c < 3; c++)
    dst[i + c] = Math.round((src[j + c]! * front + dst[i + c]! * back) / sum);
  dst[i + 3] = Math.round(sum);
}

/** A pixel context. It does not replay the page's build-time vector recordings. */
export class OffscreenCanvasRenderingContext2D {
  constructor(
    secret: symbol,
    readonly canvas: OffscreenCanvas,
  ) {
    if (secret !== key) throw new TypeError("Illegal constructor");
  }
  get [Symbol.toStringTag]() {
    return "OffscreenCanvasRenderingContext2D";
  }
  reset() {
    active(this.canvas).image = undefined;
    this.#alpha = 1;
    this.fillStyle = "#000000";
  }
  #alpha = 1;
  #fill = "#000000";
  #color = [0, 0, 0, 255];
  get globalAlpha() {
    return this.#alpha;
  }
  set globalAlpha(alpha: number) {
    if (alpha >= 0 && alpha <= 1) this.#alpha = Number(alpha);
  }
  get fillStyle() {
    return this.#fill;
  }
  set fillStyle(value: string) {
    const color = rgba(String(value));
    if (!color) return;
    this.#color = color;
    this.#fill = value;
  }
  fillRect(x: number, y: number, w: number, h: number) {
    const area = rect(x, y, w, h);
    const { width, height, data } = canvasPixels(this.canvas);
    const right = Math.min(width, area.x + area.w);
    for (let row = Math.max(0, area.y); row < Math.min(height, area.y + area.h); row++)
      for (let col = Math.max(0, area.x); col < right; col++)
        blend(data, (row * width + col) * 4, this.#color, 0, this.#alpha);
  }
  drawImage(source: ImageBitmap | OffscreenCanvas, ...args: number[]) {
    if (args.length !== 2 && args.length !== 4 && args.length < 8)
      throw new TypeError("drawImage needs 3, 5 or 9 arguments");
    if (!args.every(Number.isFinite)) return;
    const pixels =
      source instanceof OffscreenCanvas
        ? canvasPixels(source)
        : source instanceof ImageBitmap
          ? pixelsOf(source)
          : undefined;
    if (!pixels) return invalid("Expected a live ImageBitmap or OffscreenCanvas");
    const coords = args.length >= 8 ? args.splice(0, 4) : [0, 0, pixels.width, pixels.height];
    const [dx, dy, dw = pixels.width, dh = pixels.height] = args;
    const { x, y, w, h } = rect(dx!, dy!, dw, dh);
    if (!w || !h || !coords[2] || !coords[3]) return;
    const target = canvasPixels(this.canvas);
    const image = changedBitmap(pixels, [...coords, { resizeWidth: w, resizeHeight: h }], "page");
    const { data } = pixelsOf(image)!;
    for (let row = Math.max(0, -y); row < Math.min(target.height - y, h); row++)
      for (let col = Math.max(0, -x); col < Math.min(target.width - x, w); col++)
        blend(
          target.data,
          ((row + y) * target.width + x + col) * 4,
          data,
          (row * w + col) * 4,
          this.#alpha,
        );
    image.close();
  }

  createImageData(width: number | ImageData, height?: number) {
    return width instanceof ImageData
      ? new ImageData(width.width, width.height)
      : new ImageData(Math.abs(width), Math.abs(height!));
  }
  getImageData(sx: number, sy: number, sw: number, sh: number) {
    const { x, y, w, h } = rect(sx, sy, sw, sh);
    const result = this.createImageData(w, h);
    copy(canvasPixels(this.canvas), bytesOf(result), -x, -y);
    return result;
  }
  putImageData(source: ImageData, dx: number, dy: number, ...dirty: number[]) {
    if (!(source instanceof ImageData)) throw new TypeError("Expected ImageData");
    if (!source.data.byteLength) invalid("The image data is detached");
    if (dirty.length && dirty.length < 4) throw new TypeError("Incomplete dirty rectangle");
    const area = dirty.length ? rect(dirty[0]!, dirty[1]!, dirty[2]!, dirty[3]!) : undefined;
    copy(bytesOf(source), canvasPixels(this.canvas), Math.trunc(dx), Math.trunc(dy), area);
  }
  clearRect(x: number, y: number, w: number, h: number) {
    const area = rect(x, y, w, h);
    const { width, height, data } = canvasPixels(this.canvas);
    const left = Math.max(area.x, 0),
      right = Math.min(area.x + area.w, width);
    if (left >= right) return;
    for (let row = Math.max(0, area.y); row < Math.min(height, area.y + area.h); row++)
      data.fill(0, (row * width + left) * 4, (row * width + right) * 4);
  }
}

export const offscreen = {
  OffscreenCanvas,
  OffscreenCanvasRenderingContext2D,
  ImageBitmapRenderingContext,
};
