// The part of bun:ffi that wgpu-bun uses, over the C functions that the app
// links. The bundler gives this file for "bun:ffi", so wgpu-bun is unchanged.
import { native } from "./native.ts";
import type { Table } from "./externs.ts";

/** Bun has numbers here. Tables only pass them on, so the names do. */
export const FFIType = {
  ptr: "ptr",
  pointer: "ptr",
  cstring: "cstring",
  bool: "bool",
  void: "void",
  i8: "i8",
  u8: "u8",
  i16: "i16",
  u16: "u16",
  i32: "i32",
  int: "i32",
  u32: "u32",
  i64: "i64",
  u64: "u64",
  usize: "usize",
  f32: "f32",
  float: "f32",
  f64: "f64",
  double: "f64",
} as const;

const signatureOf = ({ args = [], returns = "void" }: Table[string]) =>
  args.join(",") + ":" + String(returns);

/** Finds the linked functions. It fails if one is missing or has other types. */
export function dlopen(path: string, table: Table) {
  const { calls = {}, signatures = {} } = native;
  const symbols: Record<string, (...args: unknown[]) => unknown> = {};
  for (const name of Object.keys(table)) {
    const call = calls[name];
    if (!call) throw new Error(`${path}: this app does not link ${name}. Add it to its tables.`);
    const wanted = signatureOf(table[name]!);
    if (signatures[name] !== wanted)
      throw new Error(`${path}: ${name} is linked as ${signatures[name]}, not ${wanted}`);
    symbols[name] = call;
  }
  return { symbols, close() {} };
}

export const ptr = native.address;

const reader = (kind: number) => (address: number, offset?: number) =>
  native.read(kind, address + (offset ?? 0));
export const read = {
  ptr: reader(0),
  intptr: reader(0),
  u64: reader(1),
  i64: reader(2),
  u32: reader(3),
  i32: reader(4),
  u16: reader(5),
  i16: reader(6),
  u8: reader(7),
  i8: reader(8),
  f32: reader(9),
  f64: reader(10),
};

/** The memory itself, not a copy. Bun finds the end of a string; this needs a length. */
export function toArrayBuffer(address: number, offset = 0, length?: number): ArrayBuffer {
  if (length === undefined) throw new TypeError("toArrayBuffer needs a length on Hermes");
  return native.memory(address + offset, length);
}

/** A copy of a C string. */
export class CString extends String {
  constructor(
    readonly ptr: number,
    offset = 0,
    length?: number,
  ) {
    super(
      !ptr
        ? ""
        : length === undefined
          ? native.cstring(ptr + offset)
          : new TextDecoder().decode(new Uint8Array(native.memory(ptr + offset, length))),
    );
  }
}

/** A C function that calls JavaScript, on the program's own thread only. */
export class JSCallback {
  ptr: number | null;
  readonly threadsafe = false;
  readonly #signature: string;
  constructor(call: (...args: never[]) => unknown, type: Table[string] & { threadsafe?: boolean }) {
    const { args = [], returns = "void" } = type;
    if ((returns !== "void" && returns !== "bool") || type.threadsafe)
      throw new TypeError(
        "A JSCallback on Hermes returns nothing or a bool, and is not threadsafe",
      );
    this.#signature =
      args.join(",").replaceAll("usize", "u64") + (returns === "bool" ? ":bool" : "");
    this.ptr = native.callback(this.#signature, call);
  }
  close(): void {
    if (this.ptr !== null) native.closeCallback(this.#signature, this.ptr);
    this.ptr = null;
  }
}
