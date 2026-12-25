// The runtime preset for iOS and Android. It has the exports of bun.ts.
//
// A Hermes app links its C functions, so there is no library to open: the build
// makes one checked call for each function of the tables (hermes/externs.ts).
import type { Pointer } from "bun:ffi";
import { CString, dlopen, JSCallback, ptr, toArrayBuffer } from "./hermes/bun-ffi.ts";
import { native } from "./hermes/native.ts";
import type { NativeType, Symbols } from "./symbols.ts";

export type { Pointer };
export { CString, JSCallback, ptr, toArrayBuffer };
export const availableParallelism = native.parallelism;

interface Results {
  ptr: Pointer | null;
  cstring: string | null;
  i32: number;
  u32: number;
  u64: bigint;
  usize: number;
  f32: number;
  f64: number;
  bool: boolean;
  void: undefined;
}
interface Arguments {
  ptr: Pointer | NodeJS.TypedArray | null;
  i32: number;
  u32: number;
  u64: number | bigint;
  usize: number | bigint;
  f32: number;
  f64: number;
  bool: boolean;
}
type ArgumentsOf<Types extends readonly NativeType[]> = {
  -readonly [Index in keyof Types]: Types[Index] extends keyof Arguments
    ? Arguments[Types[Index]]
    : never;
};
type Calls<Table extends Symbols> = {
  readonly [Name in keyof Table]: (
    ...args: ArgumentsOf<Table[Name]["args"]>
  ) => Results[Table[Name]["returns"]];
};

/** The functions of a table. `path` only names the library in an error. */
export function openLibrary<const Table extends Symbols>(path: string, table: Table): Calls<Table> {
  return dlopen(path, table).symbols as unknown as Calls<Table>;
}
