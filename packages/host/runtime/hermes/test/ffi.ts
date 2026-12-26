// The generated calls: what they accept, and what they refuse. Hermes only.
import { dlopen, FFIType, JSCallback, ptr, read, toArrayBuffer, CString } from "bun:ffi";
import { openLibrary } from "../../bun.ts";
import { windowSymbols } from "../../../webgpu/window-symbols.ts";

const { u32, u64, i32, ptr: p, void: v } = FFIType;
let failed = 0;
function check(name: string, ok: boolean): void {
  if (!ok) failed++;
  console.log((ok ? "ok " : "FAILED ") + name);
}
const fails = (run: () => unknown, pattern: RegExp) => {
  try {
    run();
  } catch (error) {
    return pattern.test((error as Error).message);
  }
  return false;
};
const { symbols } = dlopen("wgpu", {
  wgpu_bun_shim_sizeof: { args: [u32], returns: u64 },
  wgpu_bun_shim_last_error: { args: [p, u64], returns: u64 },
  wgpu_bun_shim_set_callback: { args: [u32, p], returns: i32 },
  wgpu_bun_shim_trampoline: { args: [u32], returns: p },
  wgpuGetVersion: { args: [], returns: u32 },
});
const any = symbols as unknown as Record<string, (...args: unknown[]) => unknown>;
check("a u64 is a BigInt", symbols.wgpu_bun_shim_sizeof(0) === 16n);
// An app has 30, as one library with the document. On the Mac this test links wgpu-bun's own.
check("the pinned wgpu-native", [29, 30].includes(symbols.wgpuGetVersion() >>> 24));
check("a null pointer is null", symbols.wgpu_bun_shim_trampoline(9) === null);
check("a view is an address", symbols.wgpu_bun_shim_set_callback(9, null) === -1);
const text = new Uint8Array(100);
const length = Number(any.wgpu_bun_shim_last_error!(text, 100n));
check(
  "C writes to a view",
  new TextDecoder().decode(text.subarray(0, length)) === "slot 9 is not one of the 7 callbacks",
);
check(
  "a string is refused",
  fails(() => any.wgpu_bun_shim_sizeof!("1"), /argument 1 needs u32, not string 1/),
);
check(
  "a fraction is refused",
  fails(() => any.wgpu_bun_shim_sizeof!(1.5), /needs u32/),
);
check(
  "undefined is refused",
  fails(() => any.wgpu_bun_shim_last_error!(undefined, 1), /argument 1 needs ptr/),
);
check(
  "a missing argument is refused",
  fails(() => any.wgpu_bun_shim_sizeof!(), /needs u32/),
);
check(
  "NaN is refused as an address",
  fails(() => any.wgpu_bun_shim_last_error!(NaN, 0), /needs ptr/),
);
check(
  "a negative BigInt is refused",
  fails(() => any.wgpu_bun_shim_last_error!(null, -1n), /needs u64/),
);
check(
  "a plain object is refused",
  fails(() => any.wgpu_bun_shim_last_error!({}, 0), /ptr\(\) needs/),
);
check(
  "an unknown function is named",
  fails(
    () => dlopen("a.so", { nothing: { args: [], returns: v } }),
    /a\.so: this app does not link nothing/,
  ),
);
check(
  "other types are refused",
  fails(
    () => dlopen("a.so", { wgpuGetVersion: { args: [], returns: p } }),
    /linked as :u32, not :ptr/,
  ),
);
check("the window table", typeof openLibrary("w", windowSymbols).hylo_window_create === "function");

const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 128, 65, 66, 0]);
const at = ptr(bytes);
check("ptr with an offset", Number(ptr(bytes, 3)) === Number(at) + 3);
check(
  "ptr outside is refused",
  fails(() => ptr(bytes, 12), /outside/),
);
check(
  "read",
  read.u32(at, 0) === 0x04030201 &&
    read.u64(at, 0) === 0x8007060504030201n &&
    read.i8(at, 7) === -128,
);
const same = new Uint8Array(toArrayBuffer(at, 1, 3));
same[0] = 9;
check("toArrayBuffer is the memory itself", bytes[1] === 9 && same.length === 3);
check("CString", String(new CString(ptr(bytes, 8))) === "AB");
const moved = new Uint8Array(4);
structuredClone(moved.buffer, { transfer: [moved.buffer] });
check(
  "a detached buffer is refused",
  fails(() => ptr(moved), /detached/),
);

const callback = new JSCallback(() => {}, { args: [u32, p, u64, u64, u64], returns: v });
check("a callback has an address", Number(callback.ptr) > 4096);
callback.close();
check(
  "a callback of other types is refused",
  fails(() => new JSCallback(() => {}, { args: [u32], returns: v }), /no C function/),
);
console.log(failed ? `${failed} FAILED` : "ffi done");
