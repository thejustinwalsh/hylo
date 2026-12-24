// Android marks the address of an allocation in its top byte, and such an address
// does not fit a number. This shows what a program sees. HYLO_TEST_C=tagged.cpp
// links the functions. `testTags` says that the app's manifest leaves the marks on.
import { CString, dlopen, ptr, read } from "bun:ffi";
import { tables } from "./tagged.ts";

const { testTags } = globalThis as { testTags?: boolean };
const c = dlopen("test", tables[0]!).symbols as unknown as Record<string, (...a: any[]) => any>;
let failed = 0;
const check = (name: string, ok: boolean, note: unknown = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok" : "FAILED"} ${name} ${note}`.trim());
};
const attempt = (run: () => unknown): string => {
  try {
    return "gives " + String(run());
  } catch (error) {
    return "throws " + (error as Error).message;
  }
};

// The upper half of the pointer in the slot, which no rounding touches.
const tag = read.u32(c.hylo_test_early_slot!(), 4) >>> 24;
check(
  testTags ? "early memory has a tag" : "early memory has no tag",
  testTags ? tag !== 0 : tag === 0,
  "0x" + tag.toString(16),
);
const returned = attempt(() => c.hylo_test_early!());
const loaded = attempt(() => read.ptr(c.hylo_test_early_slot!(), 0));
if (testTags) {
  check("a call that returns it throws", /hylo_test_early.*does not fit/.test(returned), returned);
  check("read.ptr of it throws", /does not fit/.test(loaded), loaded);
} else {
  const text = String(new CString(c.hylo_test_early!()));
  check("it is the exact address", text === "allocated before hylo_start" && returned === loaded);
}
c.hylo_test_free_early!();
check("C can still free it", true);

let exact = 0;
for (let i = 0; i < 2000; i++) {
  const address = c.hylo_test_late!();
  if (Number.isSafeInteger(address) && String(new CString(address)) === "allocated after it")
    exact++;
  c.hylo_test_free!(address);
}
check("later memory has exact addresses", exact === 2000, exact);
let own = 0;
for (let size = 1; size < 1 << 22; size *= 2) {
  const bytes = new Uint8Array(size);
  bytes[size - 1] = 77;
  if (Number.isSafeInteger(ptr(bytes)) && read.u8(ptr(bytes), size - 1) === 77) own++;
}
check("a typed array's bytes have exact addresses", own === 22, own);
console.log(failed ? `${failed} FAILED` : "pointers done");
