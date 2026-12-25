// Native calls through Bun. Files that other runtimes share import them from
// here and never from bun:ffi.
import { dlopen, type FFIFunction } from "bun:ffi";
import type { Symbols } from "./symbols.ts";

export { CString, JSCallback, ptr, toArrayBuffer, type Pointer } from "bun:ffi";
export { availableParallelism } from "node:os";

/** Load a library and return its functions, typed by the table. */
export function openLibrary<const Table extends Symbols & Record<string, FFIFunction>>(
  path: string,
  table: Table,
) {
  return dlopen(path, table).symbols;
}
