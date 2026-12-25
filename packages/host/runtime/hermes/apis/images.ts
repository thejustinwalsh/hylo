// createImageBitmap for a worker or a program without a document, and an Image for the latter.
import { bitmapsOf, type Pixels } from "../../../blitz-dom/bitmaps.ts";
import { native } from "../native.ts";
import { DOMException, Event, EventTarget } from "./events.ts";
import { fetch } from "./fetch.ts";

/** The pixels of an image file. It throws the reason if there are none. */
function decode({ buffer, byteOffset, byteLength }: Uint8Array): Pixels {
  const whole = byteLength === buffer.byteLength;
  const file = whole ? buffer : buffer.slice(byteOffset, byteOffset + byteLength);
  const [width, height, rgba] = native.decodeImage(file as ArrayBuffer);
  return { width, height, data: new Uint8Array(rgba) };
}
export const createImageBitmap = bitmapsOf(decode);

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
    const loading = (async () => decode(new Uint8Array(await (await fetch(src)).arrayBuffer())))();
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
  get data(): Uint8Array | undefined {
    return this.#pixels?.data;
  }
}
