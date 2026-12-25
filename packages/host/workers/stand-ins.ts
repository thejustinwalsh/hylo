// Objects of the web APIs in a message. An engine's structured clone does not know them, so a
// plain object stands for each one on the way.

type Test = (value: object) => boolean;

/** The language's own classes, which the clone knows. */
export const isLanguage = (value: object): boolean =>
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

/** Not by valueOf, which an object can lack or replace. */
const isBoxed = (value: object): boolean =>
  value instanceof Number ||
  value instanceof String ||
  value instanceof Boolean ||
  value instanceof Symbol;

/** Whether a message has an object that `isSpecial` knows. */
export function contains(value: unknown, isSpecial: Test, seen = new Set<object>()): boolean {
  if (typeof value !== "object" || value === null || seen.has(value)) return false;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    // By far the most common, and too slow in the way below.
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index];
      if (typeof item === "object" && item !== null && contains(item, isSpecial, seen)) return true;
    }
    return false;
  }
  if (isSpecial(value)) return true;
  if (value instanceof Map) {
    for (const [key, item] of value) if (contains(key, isSpecial, seen) || contains(item, isSpecial, seen)) return true;
    return false;
  }
  if (value instanceof Set) {
    for (const item of value) if (contains(item, isSpecial, seen)) return true;
    return false;
  }
  for (const key of Object.keys(value)) {
    // The clone reads a getter, so this must not. What it returns is a plain value or an error.
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (property && "value" in property && contains(property.value, isSpecial, seen)) return true;
  }
  return false;
}

/** The message with a stand-in for each special object. It copies what holds one, never a buffer. */
export function replaceEach(
  value: unknown,
  isSpecial: Test,
  standFor: (value: object) => object,
  seen = new Map<object, unknown>(),
): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return seen.get(value);
  const again = (next: unknown) => replaceEach(next, isSpecial, standFor, seen);
  if (isSpecial(value)) {
    const stand = standFor(value);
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
  if (!Array.isArray(value) && (isLanguage(value) || value instanceof Error || isBoxed(value)))
    return value;
  const copy: Record<string, unknown> | unknown[] = Array.isArray(value) ? new Array(value.length) : {};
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

/** Puts the real objects back, in a message that arrived. */
export function restoreEach(
  value: unknown,
  real: ReadonlyMap<object, unknown>,
  seen = new Set<object>(),
): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (real.has(value)) return real.get(value);
  if (seen.has(value) || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value;
  // The letters of a boxed string are read-only.
  if (isBoxed(value)) return value;
  seen.add(value);
  const again = (next: unknown) => restoreEach(next, real, seen);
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
