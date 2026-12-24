// The part of the platform that a Hermes app gives. It imports nothing native:
// the build links externs.ts and the program's own C into the app.
import type { Calls, Native, Pointer } from "../symbols.ts";
declare const globalThis: {
  hyloCalls: Calls;
  hyloFrame: () => boolean;
  ptr(view: ArrayBufferView): Pointer;
  print(text: string): void;
};

export const native: Native = {
  calls: globalThis.hyloCalls,
  ptr: globalThis.ptr,
  // Static Hermes has a double whose bits are the address. That also holds
  // Android's tagged addresses, which are too large for an exact number.
  store: (struct, offset, pointer) =>
    struct.setFloat64(offset, (pointer as unknown as number) ?? 0, true),
  load: (struct, offset) =>
    struct.getBigUint64(offset, true) === 0n
      ? null
      : (struct.getFloat64(offset, true) as unknown as Pointer),
};
export const name = "Static Hermes";
export const print = globalThis.print;
const missing = (what: string) => () => {
  throw new Error(what + " is not in this experiment");
};
export const net = {
  fetch: missing("fetch"),
  TextDecoder: Object,
  XMLHttpRequest: Object,
  ProgressEvent: Object,
} as never;
/** The program calls the frame, and lets promises settle after each one. */
export function drive(frame: () => boolean): void {
  globalThis.hyloFrame = frame;
}
