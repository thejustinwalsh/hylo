// The older way to read a file, and the text of a page's elements as XML.
import { ProgressEvent } from "../webgpu/progress-event.ts";
import type { DomNode } from "./dom.ts";

const kinds = ["loadstart", "progress", "load", "loadend", "error", "abort"] as const;

export class FileReader extends EventTarget {
  static readonly EMPTY = 0;
  static readonly LOADING = 1;
  static readonly DONE = 2;
  readyState = 0;
  result: string | ArrayBuffer | null = null;
  error: unknown = null;
  #run = 0;
  constructor() {
    super();
    for (const kind of kinds) {
      const name = `on${kind}`;
      Object.assign(this, { [name]: null });
      this.addEventListener(kind, (event) => {
        const handler = (this as unknown as Record<string, unknown>)[name];
        if (typeof handler === "function") handler.call(this, event);
      });
    }
  }
  #send(type: (typeof kinds)[number], loaded = 0): void {
    this.dispatchEvent(new ProgressEvent(type, { lengthComputable: true, loaded, total: loaded }));
  }
  async #read(blob: Blob, convert: (bytes: ArrayBuffer) => string | ArrayBuffer): Promise<void> {
    this.readyState = 1;
    this.result = this.error = null;
    const run = ++this.#run;
    try {
      const bytes = await blob.arrayBuffer();
      if (run !== this.#run) return;
      this.#send("loadstart");
      if (bytes.byteLength) this.#send("progress", bytes.byteLength);
      if (run !== this.#run) return;
      this.result = convert(bytes);
      this.readyState = 2;
      this.#send("load", bytes.byteLength);
    } catch (error) {
      if (run !== this.#run) return;
      this.readyState = 2;
      this.error = error;
      this.#send("error");
    }
    if (this.readyState === 2) this.#send("loadend", blob.size);
  }
  readAsArrayBuffer(blob: Blob): void {
    this.#start(blob, (bytes) => bytes);
  }
  readAsText(blob: Blob, encoding = "utf-8"): void {
    this.#start(blob, (bytes) => new TextDecoder(encoding as "utf-8").decode(bytes));
  }
  readAsDataURL(blob: Blob): void {
    const type = blob?.type || "application/octet-stream";
    this.#start(blob, (bytes) => `data:${type};base64,${Buffer.from(bytes).toString("base64")}`);
  }
  readAsBinaryString(blob: Blob): void {
    this.#start(blob, (bytes) => Buffer.from(bytes).toString("latin1"));
  }
  #start(blob: Blob, convert: (bytes: ArrayBuffer) => string | ArrayBuffer): void {
    if (!(blob instanceof Blob)) throw new TypeError("The value is not a Blob");
    if (this.readyState === 1)
      throw new DOMException("The object is already busy reading Blobs.", "InvalidStateError");
    void this.#read(blob, convert);
  }
  abort(): void {
    if (this.readyState !== 1) return;
    this.#run++;
    this.readyState = 2;
    this.result = null;
    this.#send("abort");
    this.#send("loadend");
  }
}

export class XMLSerializer {
  serializeToString(node: DomNode & { outerHTML?: string; documentElement?: { outerHTML: string } }): string {
    return node.documentElement?.outerHTML ?? node.outerHTML ?? node.textContent ?? "";
  }
}
