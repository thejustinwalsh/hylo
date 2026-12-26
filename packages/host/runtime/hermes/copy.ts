// The engine's own copy for a loop such as Emscripten's, which copies item by item. The bundler
// puts the call in front of the loop: packages/bundler/src/byte-copies.ts.

type Items = Int8Array;
type Kind = new (buffer: ArrayBufferLike, at: number, length: number) => Items;
/** Kinds of one group keep the same bits when one is copied into the other. */
const groups = new Map<object, string>();
for (const [group, kinds] of Object.entries({
  1: [Int8Array, Uint8Array, Uint8ClampedArray],
  2: [Int16Array, Uint16Array],
  4: [Int32Array, Uint32Array],
  f4: [Float32Array],
  f8: [Float64Array],
  8: [BigInt64Array, BigUint64Array],
}))
  for (const kind of kinds) groups.set(kind.prototype, group);

/**
 * Copies all of `from` into `into` at `at`, and returns how many items that were. It returns 0
 * when the loop could do anything else than a copy of memory, and the loop then does it.
 */
export function copy(into: unknown, at: unknown, from: unknown): number {
  if (!ArrayBuffer.isView(into) || !ArrayBuffer.isView(from)) return 0;
  const kind = Object.getPrototypeOf(into) as object;
  const other = Object.getPrototypeOf(from) as object;
  const group = groups.get(kind);
  if (!group || group !== groups.get(other)) return 0;
  // A negative number becomes 0 in a clamped array.
  if (kind === Uint8ClampedArray.prototype && other === Int8Array.prototype) return 0;
  const [to, source] = [into as Items, from as Items];
  const { length } = source;
  // In one buffer, the loop could read what it wrote. Past the end, it writes nothing.
  if (to.buffer === source.buffer || !Number.isInteger(at)) return 0;
  if ((at as number) < 0 || (at as number) + length > to.length) return 0;
  // Hermes only copies memory between arrays of the same kind.
  const Same = (kind as { constructor: unknown }).constructor as Kind;
  to.set(kind === other ? source : new Same(source.buffer, source.byteOffset, length), at as number);
  return length;
}
