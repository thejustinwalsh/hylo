// structuredClone of the values that a program without workers or a DOM has.
import { native } from "../native.ts";
import { Blob, File } from "./blob.ts";
import { DOMException } from "./events.ts";

const errors = { Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError };
const tagOf = (value: object) => Object.prototype.toString.call(value).slice(8, -1);
function fail(value: unknown): never {
  const what =
    typeof value === "symbol"
      ? "A symbol"
      : `${typeof value === "function" ? "A function" : tagOf(value as object)}`;
  throw new DOMException(what + " cannot be cloned", "DataCloneError");
}

export function structuredClone(
  value: unknown,
  options?: { transfer?: Iterable<unknown> } | null,
): unknown {
  if (arguments.length === 0) throw new TypeError("structuredClone needs a value");
  const transfer = [...(options?.transfer ?? [])];
  for (const [index, item] of transfer.entries()) {
    if (
      !(item instanceof ArrayBuffer) ||
      (item as { detached?: boolean }).detached ||
      transfer.indexOf(item) !== index
    )
      throw new DOMException("The transfer list has a value that cannot move", "DataCloneError");
  }
  const seen = new Map<object, unknown>();
  const copy = clone(value, seen);
  for (const buffer of transfer as ArrayBuffer[]) native.detach(buffer);
  return copy;
}

function clone(value: unknown, seen: Map<object, unknown>): unknown {
  if (typeof value === "symbol" || typeof value === "function") fail(value);
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return seen.get(value);
  const keep = <T>(copy: T): T => {
    seen.set(value, copy);
    return copy;
  };
  // Hidden values are read through the prototype's own functions, so a program
  // cannot pretend to have them.
  if (Array.isArray(value)) return properties(value, keep(new Array(value.length)), seen);
  if (value instanceof Date) return keep(new Date(value.getTime()));
  if (value instanceof RegExp) return keep(new RegExp(value.source, value.flags));
  if (
    value instanceof Boolean ||
    value instanceof Number ||
    value instanceof String ||
    value instanceof BigInt
  )
    return keep(Object(value.valueOf()));
  if (value instanceof Symbol) fail(value);
  if (value instanceof ArrayBuffer) return keep(value.slice(0));
  if (ArrayBuffer.isView(value)) {
    const buffer = clone(value.buffer, seen) as ArrayBuffer;
    const View = value.constructor as new (
      buffer: ArrayBuffer,
      offset: number,
      length: number,
    ) => unknown;
    return keep(
      new View(buffer, value.byteOffset, (value as Uint8Array).length ?? value.byteLength),
    );
  }
  if (value instanceof Map) {
    const copy = keep(new Map());
    for (const [key, item] of [...value]) copy.set(clone(key, seen), clone(item, seen));
    return copy;
  }
  if (value instanceof Set) {
    const copy = keep(new Set());
    for (const item of [...value]) copy.add(clone(item, seen));
    return copy;
  }
  if (value instanceof DOMException) return keep(new DOMException(value.message, value.name));
  if (value instanceof Error) {
    const Class = Object.hasOwn(errors, value.name)
      ? errors[value.name as keyof typeof errors]
      : Error;
    const copy = keep(Object.create(Class.prototype) as Error);
    const made = new Class();
    seen.set(value, made);
    void copy;
    for (const key of ["message", "stack", "cause"] as const) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (key === "stack" || (property && "value" in property))
        Object.defineProperty(made, key, {
          value: key === "cause" ? clone(value.cause, seen) : String(value[key]),
          configurable: true,
          writable: true,
        });
    }
    return made;
  }
  if (value instanceof File)
    return keep(
      new File([value], value.name, { type: value.type, lastModified: value.lastModified }),
    );
  if (value instanceof Blob) return keep(value.slice(0, value.size, value.type));
  if (
    value instanceof WeakMap ||
    value instanceof WeakSet ||
    value instanceof WeakRef ||
    value instanceof Promise
  )
    fail(value);
  // A class of the host, such as EventTarget, has a tag. A class of the program is copied as an object.
  if (
    !["Object", "Arguments"].includes(tagOf(value)) &&
    Symbol.toStringTag in value &&
    !Object.hasOwn(value, Symbol.toStringTag)
  )
    fail(value);
  return properties(value, keep({}), seen);
}
function properties(from: object, to: object, seen: Map<object, unknown>): object {
  for (const key of Object.keys(from)) {
    if (!Object.hasOwn(from, key)) continue;
    Object.defineProperty(to, key, {
      value: clone((from as Record<string, unknown>)[key], seen),
      configurable: true,
      enumerable: true,
      writable: true,
    });
  }
  return to;
}
