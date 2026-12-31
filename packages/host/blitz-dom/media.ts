import { createCanvasTracer, type Measurement } from "./canvas-trace.mjs";
import { decodeImage, DomElement, type DomDocument } from "./dom.ts";
import { sourceOf, webPage } from "../workers/web-address.ts";

let measurements: Record<string, Measurement> = {};
let readMeasurements: (() => Uint8Array | undefined) | undefined;
const tracer = createCanvasTracer((id) => {
  // A dev server's measurements grow while the game runs, so read them again.
  if (!measurements[id]) {
    const file = readMeasurements?.();
    if (file) measurements = JSON.parse(new TextDecoder().decode(file));
  }
  return measurements[id];
});
/** Where to find the text measurements that bake.mjs saved. */
export function setMeasurements(read: () => Uint8Array | undefined): void {
  readMeasurements = read;
}

/**
 * The window's WebGPU canvas, or a 2D canvas baked by bake.mjs. A 2D context
 * here only records what the game draws, to find the image the build saved.
 */
export class CanvasElement extends DomElement {
  #context?: object;
  #traced?: object;

  constructor(
    document: DomDocument,
    handle: number,
    private readonly createContext: (canvas: CanvasElement) => object,
    private readonly checkDrawing: (canvas: CanvasElement) => void,
  ) {
    super(document, handle);
  }
  get width() {
    return this.#size("width", 300);
  }
  set width(value: number) {
    this.setAttribute("width", Math.trunc(value) || 0);
  }
  get height() {
    return this.#size("height", 150);
  }
  set height(value: number) {
    this.setAttribute("height", Math.trunc(value) || 0);
  }
  #size(name: string, initial: number) {
    const size = parseInt(this.getAttribute(name) ?? "", 10);
    return size >= 0 ? size : initial;
  }
  getContext(type: string): object | null {
    if (type === "webgpu" && !this.#traced) return (this.#context ??= this.createContext(this));
    if (type === "2d" && !this.#context) {
      if (!this.#traced) {
        this.#traced = tracer.trace(this);
        this.ownerDocument.onConnect.set(this, () => this.checkDrawing(this));
        if (this.isConnected) this.checkDrawing(this);
      }
      return this.#traced;
    }
    return null;
  }
  /** Probing the context, constructing a path and measuring text do not draw. */
  get hasPaint() {
    const calls = tracer.counts(this);
    if (!calls) return false;
    return !!(
      calls.fill || calls.stroke || calls.fillRect || calls.strokeRect ||
      calls.fillText || calls.strokeText || calls.drawImage || calls.putImageData
    );
  }
  /** Identifies the current 2D drawing, or undefined for a WebGPU canvas. */
  get drawing(): string | undefined {
    return tracer.key(this);
  }
}

/** The size of an SVG file. Only Blitz can draw it. */
function svgSize(bytes: Uint8Array) {
  const tag = /<svg\b[^>]*>/.exec(new TextDecoder().decode(bytes))?.[0];
  if (!tag) return undefined;
  const number = (match: RegExpExecArray | null) => Number(match?.[1]) || 0;
  const [, , across = 0, down = 0] =
    /\sviewBox\s*=\s*["']([^"']*)/.exec(tag)?.[1]!.trim().split(/[\s,]+/).map(Number) ?? [];
  const ratio = across && down ? across / down : 0;
  const width = number(/\swidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/.exec(tag));
  const height = number(/\sheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/.exec(tag));
  // Without a size of its own, an SVG file fits in 300 by 150.
  const fallback = ratio ? Math.min(300, 150 * ratio) : 300;
  return {
    width: Math.round(width || (height && ratio ? height * ratio : fallback)),
    height: Math.round(height || (ratio ? (width || fallback) / ratio : 150)),
  };
}

/**
 * Blitz draws the images of the page. This class loads them too, for their events, their size
 * and texture uploads.
 */
export class ImageElement extends DomElement {
  complete = true;
  crossOrigin: string | null = null;
  /** The file's own size. */
  #size?: { width: number; height: number };
  #data?: Uint8Array;
  /** The file, for an image that is in the page. Few of them are ever textures. */
  #file?: Uint8Array;
  #src: string | null = null;

  constructor(document: DomDocument, handle: number) {
    super(document, handle);
    // One from the page's text.
    const src = super.getAttribute("src");
    if (src) this.#start(src);
  }
  /** Straight-alpha RGBA, present after the load event. */
  get pixels(): { width: number; height: number; data: Uint8Array } | undefined {
    if (this.#file) return decodeImage(this.#file);
    return this.#size && this.#data && { ...this.#size, data: this.#data };
  }
  get naturalWidth() {
    return this.#size?.width ?? 0;
  }
  get naturalHeight() {
    return this.#size?.height ?? 0;
  }
  /** The size in the page, else the attribute, else the file's size. */
  get width() {
    return (this.isConnected && this.offsetWidth) || this.#number("width") || this.naturalWidth;
  }
  set width(value: number) {
    this.setAttribute("width", Math.trunc(value) || 0);
  }
  get height() {
    return (this.isConnected && this.offsetHeight) || this.#number("height") || this.naturalHeight;
  }
  set height(value: number) {
    this.setAttribute("height", Math.trunc(value) || 0);
  }
  #number(name: string) {
    return parseInt(this.getAttribute(name) ?? "", 10) || 0;
  }
  get src(): string {
    if (!this.#src) return "";
    return URL.parse(this.#src, this.ownerDocument.baseURI)?.href ?? this.#src;
  }
  set src(url: string) {
    this.setAttribute("src", url);
  }
  /** Blitz loads an image as soon as it has the attribute, so only one in the page gets it. */
  override setAttribute(name: string, value: unknown) {
    if (name !== "src") return super.setAttribute(name, value);
    const url = String(value);
    if (this.parentNode && !this.ownerDocument.inlineImages)
      super.setAttribute("src", this.#own(url));
    this.#start(url);
  }
  override getAttribute(name: string): string | null {
    return name === "src" ? this.#src : super.getAttribute(name);
  }
  override removeAttribute(name: string) {
    super.removeAttribute(name);
    if (name !== "src") return;
    this.#src = null;
    this.#size = this.#data = this.#file = undefined;
    this.complete = true;
  }
  override inserted() {
    if (!this.#src || this.ownerDocument.inlineImages) return;
    const own = this.#own(this.#src);
    if (super.getAttribute("src") !== own) super.setAttribute("src", own);
  }
  override cloneNode(deep = false) {
    const copy = super.cloneNode(deep) as ImageElement;
    if (this.#src && copy.#src !== this.#src) copy.setAttribute("src", this.#src);
    return copy;
  }
  /** Wait until the pixels are there. */
  decode(): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = () => {
        if (this.#size) resolve();
        else reject(new DOMException("The source image cannot be decoded.", "EncodingError"));
      };
      if (this.complete) return done();
      this.addEventListener("load", done, { once: true });
      this.addEventListener("error", done, { once: true });
    });
  }
  /** Blitz knows only the page's file, and not which files the app has. */
  #own(url: string): string {
    const { baseUrl } = this.ownerDocument;
    if (!webPage() || !url) return url;
    try {
      return sourceOf(url, baseUrl, baseUrl);
    } catch {
      return url;
    }
  }
  #start(url: string) {
    this.#src = url;
    this.#size = this.#data = this.#file = undefined;
    this.complete = false;
    void this.#load(url);
  }
  async #read(url: string) {
    const address = URL.parse(this.#own(url), this.ownerDocument.baseURI);
    if (/^https?:$/.test(address?.protocol ?? "")) return this.ownerDocument.download(address!.href);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    return new Uint8Array(await response.arrayBuffer());
  }
  async #load(url: string) {
    let type = "load";
    try {
      const bytes = await this.#read(url);
      const svg = svgSize(bytes.subarray(0, 4096));
      const { width, height, data } = svg ? { ...svg, data: undefined } : decodeImage(bytes);
      if (this.#src === url) {
        this.#size = { width, height };
        if (data && this.isConnected) this.#file = bytes;
        else this.#data = data;
        if (this.ownerDocument.inlineImages)
          super.setAttribute("src", `data:image/${svg ? "svg+xml" : "*"};base64,` + Buffer.from(bytes).toString("base64"));
      }
    } catch (error) {
      console.warn("Image failed to load:", error);
      type = "error";
    }
    if (this.#src !== url) return;
    this.complete = true;
    this.invoke({ type, target: this, preventDefault() {}, stopPropagation() {} });
  }
}

/** `new Image(width, height)` */
export function newImage(document: DomDocument, width?: number, height?: number): ImageElement {
  const image = document.createElement("img") as ImageElement;
  if (width !== undefined) image.width = width;
  if (height !== undefined) image.height = height;
  return image;
}
