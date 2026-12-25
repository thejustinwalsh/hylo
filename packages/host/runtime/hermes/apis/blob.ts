// Blob and File, with their bytes in memory, and blob: addresses.
import { type ReadableStream, streamFrom } from "./streams.ts";
import { URL } from "./url.ts";

const encoder = new TextEncoder();
/** A copy of what a Blob or a body is made of. */
export function bytesOf(part: unknown): Uint8Array<ArrayBuffer> {
  if (part instanceof Blob) return contents(part);
  if (part instanceof ArrayBuffer) return new Uint8Array(part.slice(0));
  if (ArrayBuffer.isView(part))
    return new Uint8Array(part.buffer as ArrayBuffer, part.byteOffset, part.byteLength).slice();
  return encoder.encode(String(part)) as Uint8Array<ArrayBuffer>;
}
let contents: (blob: Blob) => Uint8Array<ArrayBuffer>;
const typeOf = (type: string) => (/[^ -~]/.test(type) ? "" : type.toLowerCase());

export class Blob {
  #bytes: Uint8Array<ArrayBuffer>;
  #type: string;
  static {
    contents = (blob) => blob.#bytes;
  }
  constructor(parts: Iterable<unknown> = [], options?: { type?: string; endings?: string } | null) {
    if (typeof parts !== "object" || parts === null || typeof parts[Symbol.iterator] !== "function")
      throw new TypeError("Blob needs a list of parts");
    if (
      options !== undefined &&
      options !== null &&
      typeof options !== "object" &&
      typeof options !== "function"
    )
      throw new TypeError("Blob needs an object of options");
    // A part can change the list while its text is read.
    const list: (Uint8Array<ArrayBuffer> | string)[] = [];
    for (const part of parts) {
      const isBytes =
        part instanceof Blob || part instanceof ArrayBuffer || ArrayBuffer.isView(part);
      list.push(isBytes ? bytesOf(part) : String(part));
    }
    const endings = options?.endings === undefined ? "transparent" : String(options.endings);
    if (endings !== "transparent" && endings !== "native")
      throw new TypeError(`Blob: "${endings}" is not a value of endings`);
    const type = options?.type === undefined ? "" : String(options.type);
    const chunks = list.map((part) =>
      typeof part === "string" && endings === "native"
        ? bytesOf(part.replace(/\r\n?|\n/g, "\n"))
        : typeof part === "string"
          ? bytesOf(part)
          : part,
    );
    this.#type = typeOf(type);
    this.#bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let at = 0;
    for (const chunk of chunks) {
      this.#bytes.set(chunk, at);
      at += chunk.length;
    }
  }
  get size(): number {
    return this.#bytes.length;
  }
  get type(): string {
    return this.#type;
  }
  slice(start?: number, end?: number, type?: string): Blob {
    const size = this.size;
    // A long long, which NaN makes 0 and which has limits.
    const place = (value: number | undefined, otherwise: number) => {
      if (value === undefined) return otherwise;
      const whole = Math.trunc(Number(value)) || 0;
      return whole < 0 ? Math.max(size + whole, 0) : Math.min(whole, size);
    };
    const from = place(start, 0);
    const result = new Blob([], { type: type === undefined ? "" : String(type) });
    result.#bytes = this.#bytes.slice(from, Math.max(from, place(end, size)));
    return result;
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.#bytes.slice().buffer;
  }
  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return this.#bytes.slice();
  }
  async text(): Promise<string> {
    return new TextDecoder("utf-8").decode(this.#bytes);
  }
  stream(): ReadableStream {
    let at = 0;
    const next = () => {
      const chunk = this.#bytes.slice(at, (at += 2 ** 20));
      return chunk.length ? chunk : null;
    };
    return streamFrom(next);
  }
  get [Symbol.toStringTag]() {
    return "Blob";
  }
}
export class File extends Blob {
  readonly name: string;
  readonly lastModified: number;
  constructor(
    parts: Iterable<unknown>,
    name: string,
    options?: { type?: string; endings?: string; lastModified?: number },
  ) {
    if (arguments.length < 2) throw new TypeError("File needs parts and a name");
    super(parts, options);
    this.name = String(name).toWellFormed();
    this.lastModified =
      options?.lastModified === undefined ? Date.now() : Number(options.lastModified);
  }
  override get [Symbol.toStringTag]() {
    return "File";
  }
}

const addresses = new Map<string, Blob>();
// Workers have their own, so an address must not repeat on another thread.
const scope = Math.random().toString(36).slice(2);
let nextAddress = 1;
export const blobAt = (address: string) => addresses.get(address.replace(/#.*$/, ""));
Object.assign(URL, {
  createObjectURL(blob: unknown): string {
    if (!(blob instanceof Blob)) throw new TypeError("URL.createObjectURL needs a Blob");
    const address = `blob:null/${scope}-${nextAddress++}`;
    addresses.set(address, blob);
    return address;
  },
  revokeObjectURL(address: unknown): void {
    addresses.delete(String(address));
  },
});
