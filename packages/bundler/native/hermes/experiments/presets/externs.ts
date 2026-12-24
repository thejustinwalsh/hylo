// Prints the typed unit that gives symbols.ts to Static Hermes.
import { symbols } from "./symbols.ts";

const types = {
  ptr: "c_ptr",
  cstring: "c_ptr",
  i32: "c_i32",
  u32: "c_u32",
  u64: "c_u64",
  f32: "c_f32",
  bool: "c_bool",
  void: "void",
};
const names = (args: readonly unknown[]) => args.map((_, index) => "a" + index);
console.log(`"use strict";
const text = $SHBuiltin.extern_c({ declared: true, hv: true },
  function _sh_asciiz_to_string(runtime: c_ptr, text: c_ptr, length: c_ptrdiff_t): string { throw 0; });`);
for (const [name, { args, returns }] of Object.entries(symbols)) {
  const parameters = args.map((type, index) => `a${index}: ${types[type]}`).join(", ");
  console.log(`const $${name} = $SHBuiltin.extern_c({ include: "symbols.h" },
  function ${name}(${parameters}): ${types[returns]} ${returns === "void" ? "{}" : "{ throw 0; }"});`);
}
// The parameters are \`any\`, so that Static Hermes checks what untyped code passes.
console.log("globalThis.hyloCalls = {");
for (const [name, { args, returns }] of Object.entries(symbols)) {
  const values = args.map((type, index) =>
    type === "bool"
      ? `a${index} ? 1 : 0`
      : type === "ptr"
        ? `a${index} === null ? $SHBuiltin.c_null() : a${index}`
        : "a" + index,
  );
  const call = `$${name}(${values.join(", ")})`;
  const body =
    returns === "void"
      ? `${call};`
      : returns === "cstring"
        ? `return text($SHBuiltin.c_native_runtime(), ${call}, -1);`
        : returns === "ptr"
          ? `const r: c_ptr = ${call}; return r === $SHBuiltin.c_null() ? null : (r: any);`
          : `return ${call};`;
  console.log(
    `  ${name}: function (${names(args)
      .map((a) => a + ": any")
      .join(", ")}): any { ${body} },`,
  );
}
console.log("};");
