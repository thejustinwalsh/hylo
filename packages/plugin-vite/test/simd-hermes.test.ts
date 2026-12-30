import { stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { expect, test } from "vitest";
import { hylo } from "../src/index.ts";

const kernels = `
  "use strict";
  /** @hyloSimd @hyloTypedFloat */
  function select(dest: Float32Array, values: Float32Array, n: number, limit: number, yes: number, no: number): void {
    for (let offset: number = 0; offset < n; ++offset) dest[offset] = values[offset] > limit ? yes : no;
  }
  /** @hyloSimd @hyloTypedFloat */
  function affine(dest, values, add, n, scale) {
    for (let i = 0; i < n; i++) {
      dest[i] = values[i] * scale + add[i];
    }
  }
  /** @hyloSimd @hyloTypedFloat */
  function lerp(dest, writeAt, left, readLeft, right, readRight, n, t) {
    for (let i = 0; i < n; i++) dest[writeAt + i] = left[readLeft + i] + (right[readRight + i] - left[readLeft + i]) * t;
  }
`;

function compile(
  source = kernels,
  config = { simd: true, typedFloatArrays: true },
  id = "src/float-kernels.ts",
) {
  const scripts: string[] = [];
  const plugin = hylo({
    config,
    passes: [],
    preserveUnchanged: true,
    onTypedScript: (code) => scripts.push(code),
  });
  const hook = plugin.transform as (code: string, id: string) => { code: string } | null;
  return { result: hook(source, resolve(id)), scripts };
}

function execute(compiled: ReturnType<typeof compile>, intrinsics: Record<string, unknown> = {}) {
  const realm = createContext(intrinsics);
  for (const script of compiled.scripts) runInContext(stripTypeScriptTypes(script), realm);
  runInContext(compiled.result!.code, realm);
  return realm as Record<string, (...args: unknown[]) => unknown>;
}

test("selects SIMD and typed float independently and keeps old kits on original JavaScript", () => {
  const legacy = compile(kernels, { simd: false, typedFloatArrays: false });
  expect(legacy.result).toBeNull();
  expect(legacy.scripts).toEqual([]);

  const native = compile(kernels, { simd: true, typedFloatArrays: false });
  expect(native.scripts).toEqual([]);
  expect(native.result!.code).toContain("__hyloF64Lerp");
  expect(native.result!.code).not.toContain("__hyloCanUseFloatArray");

  const typed = compile(kernels, { simd: false, typedFloatArrays: true });
  expect(typed.scripts).toHaveLength(1);
  expect(typed.scripts[0]).toContain("dest: Float32Array");
  expect(typed.scripts[0]).toContain("dest: Float64Array");
  expect(typed.result!.code).toContain("__hyloCanUseFloatArray");
  expect(typed.result!.code).not.toMatch(/__hyloF32Mask|__hyloF64Lerp|__hyloF64Affine/);
});

test("SIMD uses the exact finite prefix once, including overlapping in-place inputs", () => {
  const seen: string[] = [];
  const api = execute(compile(), {
    __hyloF32Mask(
      out: Float32Array,
      input: Float32Array,
      count: number,
      n: number,
      high: number,
      low: number,
    ) {
      seen.push("mask");
      for (let i = 0; i < count; ++i) out[i] = input[i]! > n ? high : low;
      return true;
    },
    __hyloF64Affine(
      out: Float64Array,
      input: Float64Array,
      plus: Float64Array,
      _count: number,
      scale: number,
    ) {
      seen.push("affine");
      out[0] = input[0]! * scale + plus[0]!;
      return 1;
    },
    __hyloF64Lerp(
      out: Float64Array,
      dest: number,
      left: Float64Array,
      from: number,
      right: Float64Array,
      into: number,
      _count: number,
      t: number,
    ) {
      seen.push("lerp");
      out[dest] = left[from]! + (right[into]! - left[from]!) * t;
      return 1;
    },
    __hyloCanUseFloatArray() {
      throw new Error("Native completion must not enter the typed fallback");
    },
  });
  const mask = new Float32Array([1, 3, NaN]);
  expect(api.select!(mask, mask, 3, 1, 7, -0)).toBeUndefined();
  expect([...mask]).toEqual([-0, 7, -0]);
  const affine = new Float64Array([1, 2, 3]);
  api.affine!(affine, affine, new Float64Array([1, 1, 1]), 3, 2);
  expect([...affine]).toEqual([3, 5, 7]);
  const data = new Float64Array([100, 2, 4, 8, 99]);
  api.lerp!(data, 1, data, 1, new Float64Array([3, 5, 10, 20, 25]), 2, 3, 0.5);
  expect([...data]).toEqual([100, 6, 12, 16.5, 99]);
  expect(seen).toEqual(["mask", "affine", "lerp"]);
});

test.each([false, true])(
  "tries typed ranges only after a missing or declined SIMD entry (%s)",
  (hasNative) => {
    const ranges: [number, number, number][] = [];
    const api = execute(compile(), {
      ...(hasNative && { __hyloF64Lerp: () => 0 }),
      __hyloCanUseFloatArray(value: unknown, width: number, offset: number, count: number) {
        ranges.push([width, offset, count]);
        return (
          value instanceof Float64Array &&
          width === 64 &&
          Number.isSafeInteger(offset) &&
          Number.isSafeInteger(count) &&
          offset >= 0 &&
          count >= 0 &&
          offset + count <= value.length
        );
      },
    });
    const dest = new Float64Array(4);
    api.lerp!(
      dest,
      1,
      new Float64Array([1, 2, 3]),
      0,
      new Float64Array([0, 10, 11, 12]),
      1,
      3,
      0.5,
    );
    expect(ranges).toEqual([
      [64, 1, 3],
      [64, 0, 3],
      [64, 1, 3],
    ]);
    expect([...dest]).toEqual([0, 5.5, 6.5, 7.5]);
    const slot = Object.getOwnPropertyNames(api).find((key) => key.startsWith("__hyloFloat_"))!;
    expect(Object.getOwnPropertyDescriptor(api, slot)).toMatchObject({
      writable: false,
      enumerable: false,
      configurable: false,
    });
  },
);

test("declines without invoking application getters or coercions before the original loop", () => {
  const events: string[] = [];
  const api = execute(compile(), {
    __hyloF64Affine: () => 0,
    __hyloCanUseFloatArray: () => false,
  });
  const proxy = new Proxy([1, 2], {
    get(target, key, receiver) {
      events.push(`get:${String(key)}`);
      return Reflect.get(target, key, receiver);
    },
    set(target, key, value, receiver) {
      events.push(`set:${String(key)}`);
      return Reflect.set(target, key, value, receiver);
    },
  });
  const count = {
    valueOf() {
      events.push("count");
      return 2;
    },
  };
  const factor = {
    valueOf() {
      events.push("factor");
      return 2;
    },
  };
  expect(api.affine!(proxy, proxy, [5, 6], count, factor)).toBeUndefined();
  expect(events).toEqual([
    "count",
    "get:0",
    "factor",
    "set:0",
    "count",
    "get:1",
    "factor",
    "set:1",
    "count",
  ]);
  expect(proxy[0]).toBe(7);
  expect(proxy[1]).toBe(10);
  const short = new Float64Array(2);
  api.affine!(short, new Float64Array([1]), new Float64Array([4]), 2, 3);
  expect([...short]).toEqual([7, NaN]);
});

test.each([
  "dest[i] = add[i] + values[i] * scale",
  "dest[i] = values[i + 1] * scale + add[i]",
  "dest[i] = values[i] * scale + extra[i]",
  "dest[i] += values[i] * scale + add[i]",
  "dest[i] = values[i] * scale + add[i]; return",
])("recognizes only the supported operators and binding order (%s)", (body) => {
  const candidate = `export {}; /** @hyloSimd @hyloTypedFloat */
    function affine(dest, values, add, n, scale) { for (let i = 0; i < n; i++) { ${body} } }
  `;
  const { result, scripts } = compile(candidate);
  expect(result).toBeNull();
  expect(scripts).toEqual([]);
});

test("leaves modules with an intrinsic name collision alone", () => {
  const { result, scripts } = compile(kernels + "\nconst __hyloF64Lerp = helper;\n");
  expect(result).toBeNull();
  expect(scripts).toEqual([]);
});

const interpolation = `
  "use strict";
  /** @hyloTyped @hyloSimd */
  function interpolate(dest: Float64Array, input: Float64Array, n: number, t: number) {
    const stride = 3;
    let written = 0;
    for (let from = 0; from < n; from += stride) {
      const to = from + stride;
      for (let i = 0; i < stride; i++)
        dest[written + i] = input[from + i] + (input[to + i] - input[from + i]) * t;
      written += stride;
    }
    return written;
  }
`;

test("applies nested interpolation inside the typed startup unit with a single resume loop", () => {
  const compiled = compile(interpolation, { simd: true, typedFloatArrays: false });
  const body = compiled.scripts[0]!;
  expect(body).toContain("__hyloF64Lerp");
  expect(body).not.toContain("globalThis.__hyloF64Lerp");
  expect(body.match(/dest\[written \+ i\] =/g)).toHaveLength(1);
  expect(compiled.result!.code).not.toContain("__hyloF64Lerp");

  let calls = 0;
  const partial = execute(compiled, {
    __hyloF64Lerp(
      out: Float64Array,
      dest: number,
      from: Float64Array,
      a: number,
      to: Float64Array,
      b: number,
      count: number,
      weight: number,
    ) {
      calls++;
      expect(count).toBe(3);
      out[dest] = from[a]! + (to[b]! - from[a]!) * weight;
      return 1;
    },
  });
  function run(api: ReturnType<typeof execute>) {
    const data = new Float64Array([1, 3, 5, 7, 9, 11, 2, 4, 6]);
    expect(api.interpolate!(data, data, 6, 0.5)).toBe(6);
    return [...data];
  }
  expect(run(partial)).toEqual(run(execute(compiled)));
  expect(calls).toBe(2);
});

test("keeps a nested loop with a dynamic offset in the ordinary typed implementation", () => {
  const source = interpolation.replace("const to = from + stride", "const to = input[0]");
  const { result, scripts } = compile(source, { simd: true, typedFloatArrays: false });
  expect(result).toBeTruthy();
  expect(scripts).toHaveLength(1);
  expect(scripts[0]).not.toContain("__hyloF64Lerp");
});

test("isolates startup slots for identical kernels with different effective dispatch", () => {
  const enable = { simd: true, typedFloatArrays: true };
  const variants = [
    compile(interpolation.replace(" @hyloSimd", ""), enable, "src/dynamic.ts"),
    compile(interpolation.replace("@hyloSimd", "@hyloTypedFloat"), enable, "src/branded.ts"),
    compile(interpolation, enable, "src/simd.ts"),
    compile(interpolation + "\nconst __hyloF64Lerp = undefined;", enable, "src/conflict.ts"),
  ];
  const [dynamic, branded, simd, conflict] = variants.map(({ scripts, result }) => {
    expect(scripts).toHaveLength(1);
    const slot = /__hyloNumeric_[a-f0-9]+/.exec(scripts[0]!)?.[0];
    expect(slot).toBeTruthy();
    expect(result!.code).toContain(slot!);
    return slot!;
  });
  expect(new Set([dynamic, branded, simd]).size).toBe(3);
  expect(conflict).toBe(dynamic);
  expect(variants[1]!.result!.code).toContain("__hyloCanUseFloatArray");
  expect(variants[2]!.scripts[0]).toContain("__hyloF64Lerp");
});

test("uses real views in other typed kernels without changing out-of-range reads or store conversion", () => {
  const source = `
    "use strict";
    /** @hyloTyped @hyloTypedFloat */
    function copy(input: Float64Array, output: Float64Array, start: number, count: number) {
      for (let i = 0; i < count; i++) output[i] = input[start + i];
      return count;
    }
  `;
  const compiled = compile(source, { simd: false, typedFloatArrays: true });
  expect(compiled.scripts).toHaveLength(1);
  expect(compiled.scripts[0]).toContain("input: Float64Array");
  expect(compiled.scripts[0]).toContain("input[start + i] as any");
  expect(compiled.scripts[0]).toContain("output[__hyloIndex_");
  const guardCalls: unknown[][] = [];
  const api = execute(compiled, {
    __hyloCanUseFloatArray(value: unknown, width: number, offset: number, count: number) {
      guardCalls.push([value, width, offset, count]);
      return value instanceof Float64Array && width === 64;
    },
  });
  for (const start of [-1, 0, 0.5, NaN, Infinity, 2 ** 32]) {
    const expected = new Float64Array(3);
    const actual = new Float64Array(3);
    const input = new Float64Array([91, -0, 2]).subarray(1);
    for (let i = 0; i < expected.length; i++) expected[i] = input[start + i]!;
    expect(api.copy!(input, actual, start, actual.length)).toBe(actual.length);
    expect([...actual]).toEqual([...expected]);
  }
  const output = new Float64Array(1);
  expect(api.copy!({ 0: { valueOf: () => 5 } }, output, 0, 1)).toBe(1);
  expect([...output]).toEqual([5]);
  expect(guardCalls).toHaveLength(13);
  expect(
    guardCalls.every(([, width, offset, count]) => width === 64 && offset === 0 && count === 0),
  ).toBe(true);
  const legacy = compile(source, { simd: false, typedFloatArrays: false });
  expect(legacy.scripts[0]).not.toContain("input: Float64Array");
  expect(legacy.result!.code).not.toContain("__hyloCanUseFloatArray");
});
