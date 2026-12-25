// A table of C functions is their only declaration. It names no JavaScript
// runtime: the runtime's own file, such as bun.ts, makes the calls from it.

/** The C types that a function can take or return. */
export type NativeType = "ptr" | "cstring" | "i32" | "u32" | "u64" | "usize" | "f32" | "f64" | "bool" | "void";

export type Symbols = Readonly<
  Record<string, { readonly args: readonly NativeType[]; readonly returns: NativeType }>
>;
