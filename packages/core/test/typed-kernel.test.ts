import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { typedKernel } from "../src/typed-kernel.ts";

function check(source: string) {
  const file = ts.createSourceFile("sample.hermes.ts", source, ts.ScriptTarget.Latest, true);
  function find(node: ts.Node): ts.FunctionDeclaration | undefined {
    return ts.isFunctionDeclaration(node) ? node : ts.forEachChild(node, find);
  }
  const node = find(file);
  if (!node) throw new Error("Test must contain a function declaration");
  return typedKernel(node);
}

describe("typed Hermes kernel eligibility", () => {
  it("accepts Number inputs and a scalar loop with a numeric recurrence", () => {
    expect(
      check(`
        export function kernel(limit: number, scale: number, sum: number): number {
          for (let i: number = 0; i < limit; ++i) sum += i * scale + i * scale * scale + 7;
          return sum;
        }
      `),
    ).toEqual({ name: "kernel", params: ["limit", "scale", "sum"] });
  });

  it("infers initialized Number locals and respects their block scope", () => {
    expect(
      check(`
        export function sum(limit: number, x: number): number {
          let total = -0;
          for (let i = 0; (i <= limit); i++) {
            let term = i * x;
            total = total + term / 3;
          }
          return +(total % 10);
        }
      `),
    ).toEqual({ name: "sum", params: ["limit", "x"] });
  });

  it("proves the numeric result from guarded inputs and immutable locals", () => {
    expect(check("function k(x) { const value = x * 2; return value + x; }")).toEqual({
      name: "k",
      params: ["x"],
    });
    expect(check("function k(x: number) { return x + '2'; }")).toBeUndefined();
  });

  it("keeps dynamic view reads and writes while proving closed numeric locals", () => {
    expect(
      check(`
      export function copy(input: Float32Array, out: Float64Array, count: number): number {
        let end = count;
        for (let i = 0; i < end; ++i) {
          const item = input[i];
          if (item >= 0) {
            for (let j = 0; j < 2; ++j) out[i * 2 + j] = item + j;
          } else {
            for (let j = 0; j < 2; ++j) out[i * 2 + j] = item;
          }
        }
        return end;
      }
    `),
    ).toEqual({
      name: "copy",
      params: ["input", "out", "count"],
      views: new Set(["input", "out"]),
      numbers: new Set(["count", "end", "i", "j"]),
      numberResult: true,
    });
  });

  it("keeps the result dynamic if a loop-carried dependency receives a view value", () => {
    expect(
      check(`
      export function sum(input: Float64Array, count: number): number {
        let total = 0;
        let delta = 1;
        for (let i = 0; i < count; ++i) {
          total += delta;
          delta = input[i];
        }
        return total;
      }
    `),
    ).toMatchObject({ numbers: new Set(["count", "i"]), numberResult: false });
  });

  it.each([
    ["a sloppy script", "function k(v: Float32Array) { v[0] = 1; return 0; }"],
    [
      "shadowing after a read",
      "export function k(v: Float64Array, n: number) { if (n) { v[0] = n; let n = 1; } return n; }",
    ],
    [
      "typed assertion from a dynamic load",
      "export function k(v: Float32Array) { let n: number = v[0]; return n; }",
    ],
    [
      "a capture",
      "const offset = 3; export function k(v: Float32Array) { v[offset] = 1; return 0; }",
    ],
    ["a named getter", "export function k(v: Float32Array) { v[0] = v.length; return 1; }"],
    ["another typed array kind", "export function k(v: Uint32Array) { v[0] = 1; return 0; }"],
    [
      "rebinding a view",
      "export function k(v: Float32Array, u: Float64Array) { v[0] = u[0]; v = u; return 0; }",
    ],
  ])("skips %s in float-array kernels", (_label, source) => {
    expect(check(source)).toBeUndefined();
  });

  it.each([
    ["default export", "export default function k(x: number): number { return x; }"],
    ["async", "export async function k(x: number): number { return x; }"],
    ["generator", "export function* k(x: number): number { return x; }"],
    ["ambient declaration", "export declare function k(x: number): number;"],
    [
      "overload after implementation",
      "export function k(x: number): number { return x; } export function k(x: number): number;",
    ],
    ["nested function", "namespace N { export function k(x: number): number { return x; } }"],
    ["generic", "export function k<T>(x: number): number { return x; }"],
    ["no arguments", "export function k(): number { return 1; }"],
    ["optional input", "export function k(x?: number): number { return x; }"],
    ["rest input", "export function k(...x: number[]): number { return 0; }"],
    ["default input", "export function k(x: number = 1): number { return x; }"],
    ["destructuring", "export function k({x}: {x: number}): number { return x; }"],
    ["this parameter", "export function k(this: number): number { return 1; }"],
    ["reserved export name", "export function globalThis(x: number): number { return x; }"],
    ["reserved input name", "export function k(globalThis: number): number { return globalThis; }"],
    ["nonnumeric parameter", "export function k(x: string): number { return 0; }"],
    ["nonnumeric return annotation", "export function k(x: number): any { return x; }"],
  ])("skips %s declarations", (_label, source) => {
    expect(check(source)).toBeUndefined();
  });

  it.each([
    ["captures", "return x + external;"],
    ["implicit globals", "return Infinity;"],
    ["outer assignment", "external = x; return x;"],
    ["property reads", "return x.value;"],
    ["property writes", "x.value = 1; return x;"],
    ["calls", "return Math.abs(x);"],
    ["constructors", "return new Number(x);"],
    ["this", "return this.x;"],
    ["arguments", "return arguments[0];"],
    ["nested declaration", "function inner() { return x; } return x;"],
    ["type-only assertion", "return x as number;"],
    ["nonnumeric output", "return x < 2;"],
    ["strings in arithmetic", "return x + '2';"],
    ["const mutation", "const v = x; v++; return v;"],
    ["const loop step", "for (const i = 0; i < x; ++i) x += i; return x;"],
    ["resource management", "using v = x; return v;"],
    ["uninitialized local", "let a: number; a = x; return a;"],
    ["declared nonnumbers", "let a: unknown = x; return x;"],
    ["hoisted var", "var a = x; return a;"],
    ["read before local initialization", "let a = b; let b = x; return a;"],
    ["binding shadowing", "{ let x = x + 1; } return x;"],
    ["block shadowing of an earlier read", "let a = x; { a = x; let x = 3; } return a;"],
    ["reserved local", "let globalThis = x; return globalThis;"],
    ["out-of-scope loop index", "for (let i = 0; i < x; ++i) x += i; return i;"],
    ["nonnumeric loop bound", "for (let i = 0; i < x.value; ++i) x += i; return x;"],
    ["step outside loop index", "for (let i = 0; i < x; ++x) x += i; return x;"],
    ["effect in an arithmetic expression", "return x++ * x;"],
    ["bare return", "return;"],
    ["missing return", "x++;"],
    ["conditional return", "if (x) return x; return 0;"],
    ["malformed syntax", "let y = x return y;"],
  ])("skips %s in the body", (_label, body) => {
    expect(check(`export function k(x: number): number { ${body} }`)).toBeUndefined();
  });
});
