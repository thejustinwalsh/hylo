// The part of the platform that Bun gives. The only file with bun:ffi or Bun.
import { dlopen, ptr } from "bun:ffi";
import { symbols, type Calls, type Native, type Pointer } from "../symbols.ts";

const { symbols: library } = dlopen(process.env.HYLO_NATIVE_LIB!, symbols);
const calls = { ...library } as unknown as Calls;
const error = library.hylo_window_error;
calls.hylo_window_error = () => String(error());

export const native: Native = {
  calls,
  ptr: (view) => ptr(view as Uint8Array) as unknown as Pointer,
  // Bun has a number for an address, or a bigint if a number is not exact.
  store: (struct, offset, pointer) =>
    struct.setBigUint64(offset, BigInt((pointer as never) ?? 0), true),
  load(struct, offset) {
    const address = struct.getBigUint64(offset, true);
    if (address === 0n) return null;
    return (address <= Number.MAX_SAFE_INTEGER ? Number(address) : address) as unknown as Pointer;
  },
};
export const name = `Bun ${Bun.version}`;
export const print = (text: string) => console.log(text);
export const net = { fetch, TextDecoder, XMLHttpRequest: Object, ProgressEvent: Object } as never;
/** Run frames until one returns false. Promises settle between two frames. */
export async function drive(frame: () => boolean): Promise<void> {
  while (frame()) await Bun.sleep(0);
}
