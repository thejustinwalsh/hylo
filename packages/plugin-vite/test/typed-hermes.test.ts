import { stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { targetPasses } from "@hylo/core";
import { rollup } from "rollup";
import { expect, test } from "vitest";
import { hylo } from "../src/index.ts";

const source = `
  export function work(n: number, x: number): number {
    let total = 0;
    for (let i = 0; i < n; ++i) total += x;
    return total;
  }
  export function square(__hyloArg_1: number): number { return __hyloArg_1 * __hyloArg_1; }
  export function captured(x: number): number { return x * scale; }
  const scale = 3;
`;
const file = resolve("src/math.hermes.ts");
const profile = { passes: targetPasses["hermes-static"].passes, preserveUnchanged: true };

test("isolates checked numeric entries and keeps the original JS fallback in the bundle", async () => {
  const scripts: string[] = [];
  const decisions: string[] = [];
  const bundle = await rollup({
    input: "entry.ts",
    plugins: [
      { name: "entry", resolveId: () => file + "?t=1", load: () => source },
      hylo({
        ...profile,
        onTypedScript: (code) => scripts.push(code),
        onDecisions: (_, rows) =>
          decisions.push(
            ...rows.filter((row) => row.status === "applied").map((row) => row.optimization),
          ),
      }),
    ],
  });
  try {
    const {
      output: [chunk],
    } = await bundle.generate({ format: "cjs", sourcemap: true });
    expect(chunk.map!.sourcesContent).toContain(source);
    expect(decisions.filter((name) => name === "hermes-typed-kernel")).toHaveLength(2);
    expect(scripts).toHaveLength(1);
    const typed = scripts[0]!;
    expect(typed).toContain("let total: number");
    expect(typed).toContain("let i: number");
    expect(typed).toContain(": any");
    expect(typed).not.toMatch(/scale|export|captured/);
    const globals: Record<string, (...args: number[]) => number> = {};
    const api: Record<string, (...args: unknown[]) => unknown> = {};
    new Function("globalThis", "exports", chunk.code)(globals, api);
    expect(api.work!(3, 2)).toBe(6);
    new Function("globalThis", stripTypeScriptTypes(typed))(globals);
    let calls = 0;
    for (const [key, fn] of Object.entries(globals)) {
      globals[key] = (...args) => {
        calls++;
        return fn(...args);
      };
    }
    expect(api.work!(3, 2)).toBe(6);
    expect(api.square!(4)).toBe(16);
    expect(api.work!(2, "3")).toBe("033");
    expect(api.square!(3n)).toBe(9n);
    expect(() => api.square!(Symbol())).toThrow(TypeError);
    expect(api.captured!(2)).toBe(6);
    expect(calls).toBe(2);

    const execute = new Function("globalThis", "exports", chunk.code);
    execute(null, api);
    expect(api.work!(2, 3)).toBe(6);
    let reads = 0;
    execute(
      new Proxy(globals, {
        get(obj, key) {
          reads++;
          return Reflect.get(obj, key);
        },
      }),
      api,
    );
    expect(api.work!(2, 4)).toBe(8);
    expect(reads).toBe(1);
  } finally {
    await bundle.close();
  }
});

test("requires Static Hermes collection, an opted-in module and a safe scope", () => {
  const scripts: string[] = [];
  type Hook = (code: string, id: string) => { code: string } | null;
  const hook = hylo({ ...profile, onTypedScript: (code) => scripts.push(code) }).transform as Hook;
  hook(source, file.replace(".hermes", ""));
  hook(source, file + "?worker");
  hook("// @hylo-ignore\n" + source, file);
  hook("const globalThis = {};\n" + source, file);
  hook("eval('');\n" + source, file);
  expect(scripts).toEqual([]);
  hook("#!/usr/bin/env node\n" + source, file);
  expect(scripts).toHaveLength(1);
  expect(scripts[0]).not.toContain("#!");
  const normal = hylo(profile).transform as Hook;
  expect(normal(source, file)?.code ?? "").not.toContain("__hyloNumeric_");
});

test.each(["ts", "js"])("adds types to one marked local function in a .%s file", (extension) => {
  const scripts: string[] = [];
  const hook = hylo({ ...profile, onTypedScript: (code) => scripts.push(code) }).transform as (
    code: string,
    id: string,
  ) => { code: string; map: string | null };
  const body = `
    /** @hyloTyped */
    function local(value) {
      const base = value * 2;
      for (let j = 0; j < 4; j++) value += base;
      return value;
    }
    function plain(x) { return x + 19; }
    const label = "@hyloTyped";
    globalThis.api = [local, plain, label];
  `;
  const result = hook(body, resolve("src/scalar." + extension));
  expect(scripts).toHaveLength(1);
  expect(scripts[0]).toContain("let value: number");
  expect(scripts[0]).toContain("const base: number");
  expect(scripts[0]).toContain("): number {");
  expect(scripts[0]).not.toContain("+ 19");
  expect(result.map).toBeTruthy();
  const globals = {} as { api: [(x: unknown) => unknown, (x: number) => number] };
  new Function("globalThis", stripTypeScriptTypes(scripts[0]!))(globals);
  new Function("globalThis", result.code)(globals);
  expect(globals.api[0](2)).toBe(18);
  expect(globals.api[0]("2")).toBe("24444");
  expect(globals.api[1](1)).toBe(20);
});

test("dispatches float-array kernels without changing proxy reads, writes, or coercions", () => {
  const scripts: string[] = [];
  const hook = hylo({ ...profile, onTypedScript: (code) => scripts.push(code) }).transform as (
    code: string,
    id: string,
  ) => { code: string };
  const body = `
    "use strict";
    /** @hyloTyped */
    function accumulate(input: Float32Array, out: Float64Array, count: number): number {
      let total = 0;
      for (let i = 0; i < count; ++i) {
        const value = input[i];
        out[i] = value;
        total += value;
      }
      return total;
    }
    globalThis.accumulate = accumulate;
  `;
  const { code } = hook(body, resolve("src/array-kernel.ts"));
  expect(scripts).toHaveLength(1);
  const typed = scripts[0]!;
  expect(typed).toContain("let input: any");
  expect(typed).toContain("count: number");
  expect(typed).toContain("let i: number");
  expect(typed).toContain("let total: any");
  expect(typed).toContain("const value: any = input[i]");
  expect(typed).not.toMatch(/Float32Array|Float64Array|instanceof/);

  type Call = (input: unknown, output: unknown, count: unknown) => unknown;
  const globals: Record<string, Call> = {};
  const original: Record<string, Call> = {};
  new Function("globalThis", stripTypeScriptTypes(body))(original);
  new Function("globalThis", stripTypeScriptTypes(typed))(globals);
  const slot = Object.keys(globals)[0]!;
  const entry = globals[slot]!;
  let calls = 0;
  globals[slot] = (...args) => {
    calls++;
    return entry(...args);
  };
  new Function("globalThis", code)(globals);

  function run(fn: Call, count: number | string) {
    const events: string[] = [];
    const input = new Proxy(
      [
        {
          valueOf() {
            events.push("convert");
            return "1";
          },
        },
        2,
      ],
      {
        get(target, key, receiver) {
          events.push(`read ${String(key)}`);
          return Reflect.get(target, key, receiver);
        },
      },
    );
    const output = new Proxy([], {
      set(target, key, value, receiver) {
        events.push(`write ${String(key)}`);
        return Reflect.set(target, key, value, receiver);
      },
    });
    return [fn(input, output, count), events, output.length];
  }
  expect(run(globals.accumulate!, 2)).toEqual(run(original.accumulate!, 2));
  expect(run(globals.accumulate!, "2")).toEqual(run(original.accumulate!, "2"));
  expect(calls).toBe(1);
  const shared = new Float32Array([9, 2, 3, 4]);
  expect(globals.accumulate!(shared.subarray(1, 3), shared.subarray(2), 2)).toBe(4);
  expect([...shared]).toEqual([9, 2, 2, 2]);
  expect(globals.accumulate!(new Float32Array(), new Float64Array(), 1)).toBeNaN();
  expect(() => globals.accumulate!([1], Object.freeze([0]), 1)).toThrow(TypeError);
});

test.each([
  "const globalThis = {};",
  "const {globalThis} = props;",
  'import {globalThis} from "holder";',
])("retains untyped JS for a conflicting global binding %s", (prefix) => {
  const scripts: string[] = [];
  const hook = hylo({ ...profile, onTypedScript: (code) => scripts.push(code) }).transform as (
    code: string,
    id: string,
  ) => unknown;
  hook(
    prefix + "\n/** @hyloTyped */\nfunction local(x) { return x*x; }",
    resolve("src/function.js"),
  );
  expect(scripts).toEqual([]);
});
