// Messages between runtimes. Hermes' own structured clone does the work, in native code. It
// knows the language's values and moves ArrayBuffers. This adds the objects of the web APIs,
// the checks of a transfer list, and a browser's errors.
import { Blob, bytesOf, File } from "../../runtime/hermes/apis/blob.ts";
import { DOMException } from "../../runtime/hermes/apis/events.ts";
import { MessagePort, moveOut, portAt } from "./ports.ts";
import {
  ImageBitmap,
  ImageData,
  makeBitmap,
  movablePixels,
  pixelsOf,
} from "../../blitz-dom/bitmaps.ts";
import { checkCanvas, detachCanvas, OffscreenCanvas } from "../../blitz-dom/offscreen.ts";
import { contains, isLanguage, replaceEach, restoreEach } from "../stand-ins.ts";
import { threads } from "./threads.ts";

const fail = (what: string): never => {
  throw new DOMException(what, "DataCloneError");
};
/** An object of the web APIs on its way. A plain object stands for it in the message. */
type Packed =
  | { kind: "canvas"; width: number; height: number }
  | { kind: "port"; index: number }
  | { kind: "blob"; bytes: Uint8Array; type: string; name?: string; lastModified?: number }
  | { kind: "exception"; message: string; name: string }
  | {
      kind: "bitmap" | "data";
      width: number;
      height: number;
      data: Uint8Array | Uint8ClampedArray;
    };
interface Special {
  readonly stands: object[];
  readonly packed: Packed[];
}
const MARK = "hylo:special";

const isPlain = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === Array.prototype || prototype === null;
};
/** An object of the web APIs has a tag on its class. The language's own have one too. */
const isWeb = (value: object): boolean =>
  value instanceof DOMException ||
  (!isPlain(value) &&
    !isLanguage(value) &&
    !(value instanceof Error) &&
    Symbol.toStringTag in value &&
    !Object.hasOwn(value, Symbol.toStringTag));

function pack(
  value: object,
  { ports, bitmaps, canvases }: Transfer,
  moving: ArrayBuffer[],
): Packed {
  if (value instanceof MessagePort) {
    const index = ports.indexOf(value);
    if (index < 0) fail("A MessagePort must be in the transfer list");
    return { kind: "port", index };
  }
  if (value instanceof OffscreenCanvas) {
    if (!canvases.includes(value)) fail("An OffscreenCanvas must be transferred");
    return { kind: "canvas", width: value.width, height: value.height };
  }
  if (value instanceof ImageBitmap) {
    const pixels = pixelsOf(value) ?? fail("An ImageBitmap that is closed cannot be cloned");
    if (!bitmaps.includes(value)) return { kind: "bitmap", ...pixels };
    const own = movablePixels(pixels);
    moving.push(own.data.buffer as ArrayBuffer);
    return { kind: "bitmap", ...own };
  }
  if (value instanceof ImageData) {
    const { width, height, data } = value;
    return { kind: "data", width, height, data };
  }
  if (value instanceof Blob)
    return {
      kind: "blob",
      bytes: bytesOf(value),
      type: value.type,
      ...(value instanceof File && { name: value.name, lastModified: value.lastModified }),
    };
  if (value instanceof DOMException)
    return { kind: "exception", message: value.message, name: value.name };
  return fail(`${Object.prototype.toString.call(value)} cannot be cloned`);
}

export interface Transfer {
  readonly buffers: ArrayBuffer[];
  readonly ports: MessagePort[];
  readonly bitmaps: ImageBitmap[];
  readonly canvases: OffscreenCanvas[];
}
/** The second argument of postMessage, in both of its forms, checked before anything moves. */
export function transferOf(options: unknown): Transfer {
  const given = options as { transfer?: Iterable<unknown> } & Iterable<unknown>;
  const list =
    options === undefined || options === null
      ? []
      : typeof given[Symbol.iterator] === "function"
        ? [...given]
        : [...(given.transfer ?? [])];
  const buffers: ArrayBuffer[] = [];
  const ports: MessagePort[] = [];
  const bitmaps: ImageBitmap[] = [];
  const canvases: OffscreenCanvas[] = [];
  if (new Set(list).size !== list.length) fail("The transfer list has a value twice");
  for (const item of list)
    if (item instanceof ArrayBuffer) {
      if ((item as { detached?: boolean }).detached)
        fail("The transfer list has a detached buffer");
      if (isWasmMemory(item))
        throw new TypeError("The memory of WebAssembly cannot be transferred");
      buffers.push(item);
    } else if (item instanceof MessagePort) {
      if (portAt(item) === 0) fail("The transfer list has a port that has moved");
      ports.push(item);
    } else if (item instanceof OffscreenCanvas) {
      checkCanvas(item);
      canvases.push(item);
    } else if (item instanceof ImageBitmap) {
      if (!pixelsOf(item)) fail("The transfer list has an ImageBitmap that is closed");
      bitmaps.push(item);
    } else fail("The transfer list has a value that cannot move");
  return { buffers, ports, bitmaps, canvases };
}
/** The buffers that WebAssembly.Memory has given out. Hermes would detach them. */
const wasmMemory = new WeakSet<ArrayBuffer>();
const isWasmMemory = (buffer: ArrayBuffer) => wasmMemory.has(buffer);
if (typeof WebAssembly === "object" && typeof WebAssembly.Memory === "function") {
  const property = Object.getOwnPropertyDescriptor(WebAssembly.Memory.prototype, "buffer");
  if (property?.get && property.configurable)
    Object.defineProperty(WebAssembly.Memory.prototype, "buffer", {
      ...property,
      get(this: WebAssembly.Memory) {
        const buffer = property.get!.call(this) as ArrayBuffer;
        wasmMemory.add(buffer);
        return buffer;
      },
    });
}

/** Hermes throws a plain Error for a value that it cannot clone. */
const refusal = /serializable|is out of bounds|same value twice/;

export function send(port: number, value: unknown, transfer: Transfer): void {
  const { ports, bitmaps, canvases } = transfer;
  const buffers = [...transfer.buffers];
  let message = value;
  if (contains(value, isWeb)) {
    const special: Special = { stands: [], packed: [] };
    const copy = replaceEach(value, isWeb, (item) => {
      const stand = {};
      special.packed.push(pack(item, transfer, buffers));
      special.stands.push(stand);
      return stand;
    });
    message = { [MARK]: special, value: copy };
  }
  try {
    threads.send(port, message, buffers, ports.map(portAt));
  } catch (error) {
    if (error instanceof Error && error.constructor === Error && refusal.test(error.message))
      fail(error.message);
    throw error;
  }
  for (const item of ports) moveOut(item);
  for (const item of bitmaps) item.close();
  canvases.forEach(detachCanvas);
}
/** The value of a message on this side, with the ports that came with it. */
export function open(message: unknown, ports: readonly MessagePort[]): unknown {
  if (typeof message !== "object" || message === null || !Object.hasOwn(message, MARK))
    return message;
  const { value, [MARK]: special } = message as { value: unknown; [MARK]: Special };
  const real = new Map(
    special.packed.map((packed, index) => [special.stands[index]!, make(packed, ports)]),
  );
  return restoreEach(value, real);
}
function make(packed: Packed, ports: readonly MessagePort[]): unknown {
  if (packed.kind === "canvas") return new OffscreenCanvas(packed.width, packed.height);
  if (packed.kind === "port") return ports[packed.index];
  if (packed.kind === "exception") return new DOMException(packed.message, packed.name);
  if (packed.kind === "blob") {
    const { bytes, type, name, lastModified } = packed;
    if (name === undefined) return new Blob([bytes], { type });
    return new File([bytes], name, { type, lastModified: lastModified! });
  }
  const { kind, width, height, data } = packed;
  if (kind === "data") return new ImageData(data as Uint8ClampedArray, width, height);
  return makeBitmap({ width, height, data: data as Uint8Array });
}
