// Prints the unit that calls C from Hermes, for the functions in the tables of
// tables.ts: bun externs.ts > externs.js, then shermes -typed -strict.
//
// Static Hermes trusts a declared type, and the callers are ordinary JavaScript.
// So each parameter is `any` and is checked before the call: an integer must be
// whole and in range, and an address may also be null or a view of bytes.
import { FFIType } from "bun:ffi";

export type Table = Readonly<
  Record<string, { readonly args?: readonly unknown[]; readonly returns?: unknown }>
>;

const kinds = ["ptr", "cstring", "bool", "void", "f32", "f64", "i32", "u32", "u64"] as const;
type Kind = (typeof kinds)[number];
/** A table has the names, or the numbers of bun:ffi's FFIType. */
function kindOf(type: unknown, name: string): Kind {
  const kind = kinds.find((kind) => kind === type || FFIType[kind] === type);
  if (!kind) throw new Error(`${name}: externs.ts does not know the type ${String(type)}`);
  return kind;
}
const native: Record<Kind, string> = {
  ptr: "c_ptr",
  cstring: "c_ptr",
  u64: "c_ptr",
  i32: "c_i32",
  u32: "c_u32",
  f32: "c_f32",
  f64: "c_f64",
  bool: "c_bool",
  void: "void",
};
const wordTest = (a: string) =>
  `typeof ${a} === "number" && ${a} >= 0 && ${a} <= 9007199254740991 && floor(${a}) === ${a}`;
const tests: Record<Exclude<Kind, "bool" | "void">, (a: string) => string> = {
  ptr: wordTest,
  cstring: wordTest,
  u64: wordTest,
  i32: (a) => `(${a} | 0) === ${a}`,
  u32: (a) => `(${a} >>> 0) === ${a}`,
  f32: (a) => `typeof ${a} === "number"`,
  f64: (a) => `typeof ${a} === "number"`,
};

const helpers = `"use strict";
const word = $SHBuiltin.extern_c({ include: "native.h" },
  function hylo_word(value: c_f64): c_ptr { throw 0; });
const number = $SHBuiltin.extern_c({ include: "native.h" },
  function hylo_number(value: c_ptr): c_f64 { throw 0; });
const text = $SHBuiltin.extern_c({ declared: true, hv: true },
  function _sh_asciiz_to_string(runtime: c_ptr, text: c_ptr, length: c_ptrdiff_t): string { throw 0; });
const address: any = globalThis.hyloHermes.address;
const Big: any = globalThis.BigInt;
const Num: any = globalThis.Number;
const Text: any = globalThis.String;
const Fault: any = globalThis.TypeError;
const floor: any = globalThis.Math.floor;
const all: any = Big("0xffffffffffffffff");
// For what the inline test of a parameter did not accept.
function convert(value: any, kind: any, where: any): any {
  if (kind === "ptr") {
    if (value === null) return 0;
    if (typeof value === "object") return address(value);
  }
  if (typeof value === "bigint" && (kind === "ptr" || kind === "u64")) {
    if (value === all) return 18446744073709551616;
    const whole: any = Num(value);
    if (whole >= 0 && whole <= 9007199254740991) return whole;
  }
  if (kind === "bool" && (value === 0 || value === 1)) return value;
  // A negative i32 in a u32, as C converts it.
  if (kind === "u32" && (value | 0) === value) return value + 4294967296;
  throw new Fault(where + " needs " + kind + ", not " + typeof value + " " + Text(value));
}`;

export function externs(tables: readonly Table[]): string {
  const declarations: string[] = [];
  const calls: string[] = [];
  const signatures: string[] = [];
  const seen = new Set<string>();
  for (const [name, { args = [], returns = "void" }] of tables.flatMap((t) => Object.entries(t))) {
    if (seen.has(name)) throw new Error(name + " is in two tables");
    seen.add(name);
    const from = args.map((type) => kindOf(type, name));
    const to = kindOf(returns, name);
    const parameters = from.map((kind, index) => `a${index}: ${native[kind]}`).join(", ");
    declarations.push(
      `const $${name} = $SHBuiltin.extern_c({}, function ${name}(${parameters}): ${native[to]} ${
        to === "void" ? "{}" : "{ throw 0; }"
      });`,
    );
    const values = from.map((kind, index) => {
      const a = "a" + index;
      const pointer = kind === "cstring" ? "ptr" : kind;
      const slow = `convert(${a}, "${pointer}", "${name}: argument ${index + 1}")`;
      if (kind === "void") throw new Error(name + " has a void parameter");
      if (kind === "bool") return `${a} === true ? 1 : ${a} === false ? 0 : (${slow}: number)`;
      const value = `(${tests[kind](a)} ? ${a} : ${slow}: number)`;
      return native[kind] === "c_ptr" ? `word(${value})` : value;
    });
    const call = `$${name}(${values.join(", ")})`;
    const body = {
      void: `${call};`,
      cstring: `const r: c_ptr = ${call}; return number(r) === 0 ? null : text($SHBuiltin.c_native_runtime(), r, -1);`,
      ptr: `const r: number = number(${call}); return r === 0 ? null : r;`,
      u64: `return Big(number(${call}));`,
    }[to as string];
    calls.push(
      `  ${name}: function (${from.map((_, index) => `a${index}: any`).join(", ")}): any { ${
        body ?? `return ${call};`
      } },`,
    );
    signatures.push(`  ${name}: "${from.join(",")}:${to}",`);
  }
  return [
    helpers,
    ...declarations,
    "globalThis.hyloHermes.calls = {",
    ...calls,
    "};",
    "globalThis.hyloHermes.signatures = {",
    ...signatures,
    "};",
    "",
  ].join("\n");
}
