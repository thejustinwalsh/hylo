import type { Pointer } from "../runtime/bun.ts";

// The prototype's JS wrappers use numeric pointers. Refuse a representation
// that cannot be transported without losing address bits.
export function asPointer(value: Pointer | bigint | null): Pointer | null {
  if (value === null || value === 0n || value === 0) return null;
  const address = Number(value);
  if (!Number.isSafeInteger(address) || address < 0) {
    throw new Error("Native pointer exceeds the prototype's numeric address range");
  }
  return address as Pointer;
}
