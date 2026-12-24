// Typed TypeScript that calls C. Static Hermes turns each call into a C call.
"use strict";

const add = $SHBuiltin.extern_c(
  { include: "probe.h" },
  function probe_add(a: c_f64, b: c_f64): c_f64 {
    throw 0;
  },
);
const sum = $SHBuiltin.extern_c(
  { include: "probe.h" },
  function probe_sum(values: c_ptr, count: c_u32): c_f64 {
    throw 0;
  },
);
const length = $SHBuiltin.extern_c(
  { include: "probe.h" },
  function probe_length(text: c_ptr): c_u32 {
    throw 0;
  },
);
const system = $SHBuiltin.extern_c({ include: "probe.h" }, function probe_system(): c_ptr {
  throw 0;
});
const start = $SHBuiltin.extern_c({ include: "probe.h" }, function probe_start(id: c_u32): void {});
const next = $SHBuiltin.extern_c({ include: "probe.h" }, function probe_next(out: c_ptr): c_i32 {
  throw 0;
});
const toText = $SHBuiltin.extern_c(
  { declared: true, hv: true },
  function _sh_asciiz_to_string(runtime: c_ptr, text: c_ptr, length: c_ptrdiff_t): string {
    throw 0;
  },
);

// The loop is typed, so this measures the C call alone.
function typedCalls(count: number): number {
  let total: number = 0;
  for (let i: number = 0; i < count; ++i) total = add(total, 1);
  return total;
}

// Untyped code reaches the library through these functions. Static Hermes does
// not check the arguments of a call from untyped code, so an annotation such as
// `a: number` would read a string's bits as a number. `any` makes it insert the
// checks at the use instead.
globalThis.native = {
  add: function (a: any, b: any): number {
    return add(a, b);
  },
  addUnchecked: function (a: number, b: number): number {
    return add(a, b);
  },
  sum: function (values: any, count: any): number {
    return sum(values, count);
  },
  length: function (text: any): number {
    return length(text);
  },
  system: function (): string {
    return toText($SHBuiltin.c_native_runtime(), system(), -1);
  },
  start: function (id: any): void {
    start(id);
  },
  next: function (out: any): number {
    return next(out);
  },
  typedCalls: function (count: any): number {
    return typedCalls(count);
  },
};
