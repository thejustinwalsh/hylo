import { createCanvasTracer, type Measurement } from "./canvas-trace.mjs";
import { decodeImage, DomElement, type DomDocument } from "./dom.ts";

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
  width = 300;
  height = 150;
  #context?: object;
  #traced?: object;

  constructor(
    document: DomDocument,
    handle: number,
    private readonly createContext: (canvas: CanvasElement) => object,
  ) {
    super(document, handle);
  }
  getContext(type: string): object | null {
    if (type === "webgpu" && !this.#traced) return (this.#context ??= this.createContext(this));
    if (type === "2d" && !this.#context) return (this.#traced ??= tracer.trace(this));
    return null;
  }
  /** Identifies the current 2D drawing, or undefined for a WebGPU canvas. */
  get drawing(): string | undefined {
    return tracer.key(this);
  }
}

/** Decodes for texture uploads. Blitz does not paint these images. */
export class ImageElement extends DomElement {
  width = 0;
  height = 0;
  complete = true;
  crossOrigin: string | null = null;
  /** Straight-alpha RGBA, present after the load event. */
  data?: Uint8Array;
  #src = "";

  get naturalWidth() {
    return this.width;
  }
  get naturalHeight() {
    return this.height;
  }
  get src() {
    return this.#src;
  }
  /** Blitz loads and draws the image too, but only one that is in the page. */
  override inserted() {
    if (this.#src && !this.ownerDocument.inlineImages) this.setAttribute("src", this.#src);
  }
  override cloneNode(deep = false) {
    const copy = super.cloneNode(deep) as ImageElement;
    if (this.#src) copy.src = this.#src;
    return copy;
  }
  set src(url: string) {
    this.#src = url;
    if (this.parentNode && !this.ownerDocument.inlineImages) this.setAttribute("src", url);
    this.complete = false;
    void this.#load(url);
  }
  async #load(url: string) {
    let type = "load";
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${response.status} ${url}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const image = decodeImage(bytes);
      if (this.#src === url) {
        Object.assign(this, image);
        if (this.ownerDocument.inlineImages)
          this.setAttribute("src", "data:image/*;base64," + Buffer.from(bytes).toString("base64"));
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
