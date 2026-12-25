// Messages between runtimes. Hermes' own structured clone does the work, in native code. It
// knows the language's values and moves ArrayBuffers. This adds the objects of the web APIs,
// the checks of a transfer list, and a browser's errors.
import { Blob, bytesOf, File } from "../../runtime/hermes/apis/blob.ts";
import { DOMException } from "../../runtime/hermes/apis/events.ts";
import { MessagePort, moveOut, portAt } from "./ports.ts";
import { threads } from "./threads.ts";

const fail = (what: string): never => {
  throw new DOMException(what, "DataCloneError");
};
/** An object of the web APIs on its way. A plain object stands for it in the message. */
type Packed =
  | { kind: "port"; index: number }
  | { kind: "blob"; bytes: Uint8Array; type: string; name?: string; lastModified?: number }
  | { kind: "exception"; message: string; name: string };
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
const isLanguage = (value: object): boolean =>
  value instanceof ArrayBuffer ||
  ArrayBuffer.isView(value) ||
  value instanceof Map ||
  value instanceof Set ||
  value instanceof Date ||
  value instanceof RegExp ||
  value instanceof Promise ||
  value instanceof BigInt ||
  value instanceof WeakMap ||
  value instanceof WeakSet ||
  value instanceof WeakRef ||
  typeof value === "function";
const isWeb = (value: object): boolean =>
  value instanceof DOMException ||
  (!isPlain(value) &&
    !isLanguage(value) &&
    !(value instanceof Error) &&
    Symbol.toStringTag in value &&
    !Object.hasOwn(value, Symbol.toStringTag));

/** Whether a message has an object that Hermes would copy as if it were a plain one. */
function hasWeb(value: unknown, seen: Set<object>): boolean {
  if (typeof value !== "object" || value === null || seen.has(value)) return false;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    // By far the most common, and too slow in the way below.
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index];
      if (typeof item === "object" && item !== null && hasWeb(item, seen)) return true;
    }
    return false;
  }
  if (isWeb(value)) return true;
  if (value instanceof Map) {
    for (const [key, item] of value) if (hasWeb(key, seen) || hasWeb(item, seen)) return true;
    return false;
  }
  if (value instanceof Set) {
    for (const item of value) if (hasWeb(item, seen)) return true;
    return false;
  }
  for (const key of Object.keys(value)) {
    // The clone reads a getter, so this must not. What it returns is a plain value or an error.
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (property && "value" in property && hasWeb(property.value, seen)) return true;
  }
  return false;
}
/** The message with a plain object in the place of each web object. Buffers stay the same. */
function pack(
  value: unknown,
  ports: MessagePort[],
  special: Special,
  seen: Map<object, unknown>,
): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return seen.get(value);
  const again = (next: unknown) => pack(next, ports, special, seen);
  if (isWeb(value)) {
    let packed: Packed;
    if (value instanceof MessagePort) {
      const index = ports.indexOf(value);
      if (index < 0) fail("A MessagePort must be in the transfer list");
      packed = { kind: "port", index };
    } else if (value instanceof Blob)
      packed = {
        kind: "blob",
        bytes: bytesOf(value),
        type: value.type,
        ...(value instanceof File && { name: value.name, lastModified: value.lastModified }),
      };
    else if (value instanceof DOMException)
      packed = { kind: "exception", message: value.message, name: value.name };
    else return fail(`${Object.prototype.toString.call(value)} cannot be cloned`);
    const stand = {};
    special.stands.push(stand);
    special.packed.push(packed);
    seen.set(value, stand);
    return stand;
  }
  if (value instanceof Map) {
    const copy = new Map();
    seen.set(value, copy);
    for (const [key, item] of value) copy.set(again(key), again(item));
    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set();
    seen.set(value, copy);
    for (const item of value) copy.add(again(item));
    return copy;
  }
  if (
    !Array.isArray(value) &&
    (isLanguage(value) ||
      value instanceof Error ||
      (Object(value.valueOf()) !== value && !isPlain(value)))
  )
    return value;
  const copy: Record<string, unknown> | unknown[] = Array.isArray(value)
    ? new Array(value.length)
    : {};
  seen.set(value, copy);
  for (const key of Object.keys(value))
    Object.defineProperty(copy, key, {
      value: again((value as Record<string, unknown>)[key]),
      configurable: true,
      enumerable: true,
      writable: true,
    });
  return copy;
}
function unpack(value: unknown, real: Map<object, unknown>, seen: Set<object>): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (real.has(value)) return real.get(value);
  if (seen.has(value) || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value;
  seen.add(value);
  const again = (next: unknown) => unpack(next, real, seen);
  if (value instanceof Map) {
    const items = [...value];
    value.clear();
    for (const [key, item] of items) value.set(again(key), again(item));
  } else if (value instanceof Set) {
    const items = [...value];
    value.clear();
    for (const item of items) value.add(again(item));
  } else
    for (const key of Object.keys(value))
      (value as Record<string, unknown>)[key] = again((value as Record<string, unknown>)[key]);
  return value;
}

export interface Transfer {
  readonly buffers: ArrayBuffer[];
  readonly ports: MessagePort[];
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
    } else fail("The transfer list has a value that cannot move");
  return { buffers, ports };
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

export function send(port: number, value: unknown, { buffers, ports }: Transfer): void {
  let message = value;
  if (hasWeb(value, new Set())) {
    const special: Special = { stands: [], packed: [] };
    const copy = pack(value, ports, special, new Map());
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
}
/** The value of a message on this side, with the ports that came with it. */
export function open(message: unknown, ports: readonly MessagePort[]): unknown {
  if (typeof message !== "object" || message === null || !Object.hasOwn(message, MARK))
    return message;
  const { value, [MARK]: special } = message as { value: unknown; [MARK]: Special };
  const real = new Map<object, unknown>();
  for (const [index, packed] of special.packed.entries())
    real.set(
      special.stands[index]!,
      packed.kind === "port"
        ? ports[packed.index]
        : packed.kind === "exception"
          ? new DOMException(packed.message, packed.name)
          : packed.name === undefined
            ? new Blob([packed.bytes], { type: packed.type })
            : new File([packed.bytes], packed.name, {
                type: packed.type,
                lastModified: packed.lastModified!,
              }),
    );
  return unpack(value, real, new Set());
}
