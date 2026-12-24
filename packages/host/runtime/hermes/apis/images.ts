// createImageBitmap and Image, with their pixels as RGBA bytes.
import { native } from "../native.ts";
import { Blob } from "./blob.ts";
import { DOMException, Event, EventTarget } from "./events.ts";
import { fetch } from "./fetch.ts";

interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array<ArrayBuffer>;
}
export class ImageBitmap {
  #pixels: Pixels | undefined;
  constructor(pixels: Pixels) {
    this.#pixels = pixels;
  }
  get width(): number {
    return this.#pixels?.width ?? 0;
  }
  get height(): number {
    return this.#pixels?.height ?? 0;
  }
  /** Not in a browser: the pixels, which the host uploads to a texture. */
  get data(): Uint8Array<ArrayBuffer> {
    if (!this.#pixels) throw new DOMException("The ImageBitmap is closed", "InvalidStateError");
    return this.#pixels.data;
  }
  close(): void {
    this.#pixels = undefined;
  }
}

function decode(file: ArrayBuffer): Pixels {
  try {
    const [width, height, rgba] = native.decodeImage(file);
    return { width, height, data: new Uint8Array(rgba) };
  } catch (error) {
    throw new DOMException(
      `The image could not be decoded: ${(error as Error).message}. Hylo on Hermes reads PNG, JPEG, GIF and BMP.`,
      "InvalidStateError",
    );
  }
}

interface BitmapOptions {
  imageOrientation?: string;
  premultiplyAlpha?: string;
  colorSpaceConversion?: string;
  resizeWidth?: number;
  resizeHeight?: number;
}
export async function createImageBitmap(source: unknown, ...rest: unknown[]): Promise<ImageBitmap> {
  const crop =
    rest.length >= 4
      ? (rest.slice(0, 4).map(Number) as [number, number, number, number])
      : undefined;
  const options = (rest[crop ? 4 : 0] ?? {}) as BitmapOptions;
  if (options.resizeWidth !== undefined || options.resizeHeight !== undefined)
    throw new DOMException("createImageBitmap cannot resize on Hermes yet", "NotSupportedError");
  if (options.premultiplyAlpha === "premultiply")
    throw new DOMException(
      "createImageBitmap keeps the alpha separate on Hermes",
      "NotSupportedError",
    );
  const { width, height, data } = await pixelsOf(source);
  const [x, y, w, h] = crop ?? [0, 0, width, height];
  if (!w || !h) throw new RangeError("createImageBitmap: the size is zero");
  // A negative size goes left or up. What is outside the image is transparent.
  const left = Math.min(x, x + w);
  const top = Math.min(y, y + h);
  const flip = options.imageOrientation === "flipY";
  const result = {
    width: Math.abs(w),
    height: Math.abs(h),
    data: new Uint8Array(Math.abs(w * h) * 4),
  };
  const from = Math.max(left, 0);
  const to = Math.min(left + result.width, width);
  for (let row = 0; row < result.height && from < to; row++) {
    const line = top + row;
    if (line < 0 || line >= height) continue;
    const target = flip ? result.height - 1 - row : row;
    result.data.set(
      data.subarray((line * width + from) * 4, (line * width + to) * 4),
      (target * result.width + from - left) * 4,
    );
  }
  return new ImageBitmap(result);
}
async function pixelsOf(source: unknown): Promise<Pixels> {
  if (source instanceof Blob) return decode(await source.arrayBuffer());
  const { width, height, data } = (source ?? {}) as Partial<Pixels>;
  if (ArrayBuffer.isView(data) && width && height && data.byteLength === width * height * 4)
    return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
  throw new TypeError("createImageBitmap needs a Blob, an ImageData, an Image or an ImageBitmap");
}

/** Enough of HTMLImageElement for three.js: set src, wait for "load", read the pixels. */
export class Image extends EventTarget {
  crossOrigin: string | null = null;
  onload: ((event?: unknown) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  #src = "";
  #pixels: Pixels | undefined;
  #loading: Promise<void> | undefined;
  constructor(_width?: number, _height?: number) {
    super();
  }
  get src(): string {
    return this.#src;
  }
  set src(value: string) {
    const src = (this.#src = String(value));
    this.#pixels = undefined;
    const loading = (async () => decode(await (await fetch(src)).arrayBuffer()))();
    const done = (type: "load" | "error") => {
      const event = new Event(type);
      this[type === "load" ? "onload" : "onerror"]?.(event);
      this.dispatchEvent(event);
    };
    this.#loading = loading.then(
      (pixels) => {
        // A later src replaces this one.
        if (this.#loading !== current) return;
        this.#pixels = pixels;
        done("load");
      },
      (error: unknown) => {
        if (this.#loading !== current) return;
        console.warn(`Image ${src.slice(0, 100)}:`, (error as Error).message);
        done("error");
      },
    );
    const current = this.#loading;
  }
  async decode(): Promise<void> {
    await this.#loading;
    if (!this.#pixels) throw new DOMException("The image could not be decoded", "EncodingError");
  }
  get complete(): boolean {
    return !this.#src || this.#pixels !== undefined;
  }
  get width(): number {
    return this.#pixels?.width ?? 0;
  }
  get height(): number {
    return this.#pixels?.height ?? 0;
  }
  get naturalWidth(): number {
    return this.width;
  }
  get naturalHeight(): number {
    return this.height;
  }
  /** Not in a browser: the pixels, which the host uploads to a texture. */
  get data(): Uint8Array<ArrayBuffer> | undefined {
    return this.#pixels?.data;
  }
}
