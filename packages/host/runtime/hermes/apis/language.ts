// Functions of the language that this Hermes does not have yet. Its syntax is in
// packages/bundler/src/hermes-syntax.ts.
import { native } from "../native.ts";

const define = (target: object, methods: Record<string, unknown>) => {
  for (const [name, value] of Object.entries(methods))
    if (!Object.hasOwn(target, name))
      Object.defineProperty(target, name, { value, writable: true, configurable: true });
};

// What `using` calls. The helpers of Bun, esbuild and TypeScript take these when they run first.
for (const name of ["dispose", "asyncDispose"])
  if (!Object.hasOwn(Symbol, name))
    Object.defineProperty(Symbol, name, { value: Symbol.for("Symbol." + name) });

define(Array, {
  async fromAsync(
    this: unknown,
    items: AsyncIterable<unknown> | Iterable<unknown> | ArrayLike<unknown>,
    change?: (item: unknown, index: number) => unknown,
    scope?: unknown,
  ): Promise<unknown[]> {
    if (change !== undefined && typeof change !== "function")
      throw new TypeError("Array.fromAsync needs a function to change the items");
    const list = (typeof this === "function" ? new (this as ArrayConstructor)() : []) as unknown[];
    let index = 0;
    const add = async (item: unknown) => {
      const value = change ? await change.call(scope, item, index) : item;
      Object.defineProperty(list, index++, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    };
    if (Symbol.asyncIterator in Object(items) || Symbol.iterator in Object(items))
      for await (const item of items as AsyncIterable<unknown>) await add(item);
    else {
      const from = Object(items) as ArrayLike<unknown>;
      for (let at = 0; at < from.length; at++) await add(await from[at]);
    }
    list.length = index;
    return list;
  },
});

function transfer(this: ArrayBuffer, length?: number): ArrayBuffer {
  const { byteLength } = this;
  const size = length === undefined ? byteLength : Math.trunc(Number(length)) || 0;
  if (size < 0) throw new RangeError("ArrayBuffer.transfer needs a size from 0 up");
  // This throws for a buffer that is already empty because its memory moved.
  const from = new Uint8Array(this, 0, Math.min(size, byteLength));
  // A copy, and not a move as in browsers: the engine gives no way to take the memory over.
  const moved = new ArrayBuffer(size);
  new Uint8Array(moved).set(from);
  native.detach(this);
  return moved;
}
define(ArrayBuffer.prototype, { transfer, transferToFixedLength: transfer });
