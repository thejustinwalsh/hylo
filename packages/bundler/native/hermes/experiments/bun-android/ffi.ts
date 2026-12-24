// What the host asks of bun:ffi: libraries, typed arrays, callbacks and pointers
// that come back from C as numbers.
import { CString, dlopen, JSCallback, ptr, read } from "bun:ffi";
const step = (name: string, run: () => unknown) => {
  try {
    console.log(name + ":", run());
  } catch (error) {
    console.log(name + ": FAILED", String(error));
  }
};
console.log(`Bun ${Bun.version}, ${process.platform} ${process.arch}`);
step("strlen of a typed array", () => {
  const c = dlopen("libc.so", { strlen: { args: ["ptr"], returns: "u64" } });
  return c.symbols.strlen(ptr(new Uint8Array([72, 121, 108, 111, 0])));
});
step("callback", () => {
  const c = dlopen("libc.so", { qsort: { args: ["ptr", "u64", "u64", "ptr"], returns: "void" } });
  const values = new Int32Array([3, 1, 2]);
  const compare = new JSCallback((a, b) => read.i32(a) - read.i32(b), {
    args: ["ptr", "ptr"],
    returns: "i32",
  });
  c.symbols.qsort(ptr(values), 3, 4, compare.ptr);
  return values.join();
});
for (const returns of ["ptr", "u64"] as const)
  step(`malloc returned as ${returns}`, () => {
    const c = dlopen("libc.so", {
      malloc: { args: ["u64"], returns },
      strcpy: { args: ["ptr", "ptr"], returns: "ptr" },
    });
    const address = c.symbols.malloc(64) as number;
    console.log(
      `  ${typeof address} 0x${BigInt(address).toString(16)}, safe integer ${Number.isSafeInteger(Number(address))}`,
    );
    c.symbols.strcpy(address as never, ptr(new Uint8Array([72, 105, 0])));
    return `${new CString(address as never)}`;
  });
