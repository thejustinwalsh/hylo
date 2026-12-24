import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { inlinePass } from "../src/passes/inline.ts";
import { defaultOptimizationPasses } from "../src/default-passes.ts";
import { differential } from "./differential.ts";

function run(code: string) {
  return transform(
    { code, fileName: "s.ts" },
    { createOracle: createStradaOracle, passes: [inlinePass] },
  );
}

function evalResult(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  new Function(code)();
  return g.__r;
}

function applied(out: { decisions: readonly DecisionRecord[] }): DecisionRecord[] {
  return out.decisions.filter((d) => d.optimization === "inline" && d.status === "applied");
}

/** Transform `code` beside a helper module, as a bundler does. */
function runBeside(helper: string, code: string) {
  const dir = mkdtempSync(join(tmpdir(), "hylo-inline-"));
  try {
    writeFileSync(join(dir, "helper.js"), helper);
    const fileName = join(dir, "main.js");
    writeFileSync(fileName, code);
    return transform(
      { code, fileName },
      { createOracle: createStradaOracle, passes: [inlinePass] },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("inlining", () => {
  it("prints literals and comments of another module from that module", () => {
    // The digits fill the offsets of every literal in the helper.
    const filler = `// ${"9".repeat(200)}\n`;
    const out = runBeside(
      "export function ease(t) { return 1 - (1 - t) * (1 - t); }\n" +
        "export const label = (x) => x;\n" +
        "export function tag(x) { return 'a' + x + `b${x}c`; }\n",
      filler +
        "import { ease, tag } from './helper.js';\n" +
        "globalThis.__r = [ease(0.5), tag('z')];",
    );
    expect(applied(out).length).toBeGreaterThan(0);
    expect(out.code.replace(filler, "")).not.toContain("99");
    const body = out.code.replace(/^import .*$/m, "");
    expect(evalResult(`const tag = (x) => 'a' + x + \`b\${x}c\`;\n${body}`)).toEqual([
      0.75,
      "azbzc",
    ]);
  });

  it("inlines a pure single-return helper over its parameters", () => {
    const out = run(
      "function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }\n" +
        "globalThis.__r = lerp(10, 20, 0.5);",
    );
    expect(evalResult(out.code)).toBe(15);
    expect(applied(out).length).toBe(1);
  });

  it("substitutes a parameter used more than once", () => {
    const out = run(
      "function sq(x: number) { return x * x; }\n" + "globalThis.__r = sq(5) + sq(2);",
    );
    expect(evalResult(out.code)).toBe(29); // 25 + 4
    expect(applied(out).length).toBe(2);
  });

  it("inlines a pure const-prefix helper", () => {
    const out = run(
      "function affine(x: number, scale: number) {\n" +
        "  const doubled = x * scale;\n" +
        "  const shifted = doubled + 3;\n" +
        "  return shifted * shifted;\n" +
        "}\n" +
        "globalThis.__r = affine(2, 5);",
    );
    expect(evalResult(out.code)).toBe(169);
    expect(applied(out).length).toBe(1);
    expect(applied(out)[0]?.evidence).toMatchObject({ shape: "pure-const-prefix" });
  });

  it("inlines pure local object-literal field reads", () => {
    const out = run(
      "function area(ax: number, ay: number, bx: number, by: number) {\n" +
        "  const ab = { x: bx - ax, y: by - ay };\n" +
        "  const ac = { x: ax + bx, y: ay + by };\n" +
        "  return ab.x * ac.y - ab.y * ac.x;\n" +
        "}\n" +
        "globalThis.__r = area(1, 2, 5, 7);",
    );
    expect(evalResult(out.code)).toBe(4 * 9 - 5 * 6);
    expect(applied(out).length).toBe(1);
    expect(out.code).not.toContain("area(1");
  });

  it("inlines a helper returning shorthand object properties", () => {
    const out = run(
      "function pair(x: number, y: number) { return { x, y }; }\n" +
        "const out = pair(2, 3);\n" +
        "globalThis.__r = out.x * 10 + out.y;",
    );
    expect(evalResult(out.code)).toBe(23);
    expect(applied(out).length).toBe(1);
    expect(out.code).toContain("{ x: 2, y: 3 }");
  });

  it("does NOT inline a helper with local object accessor fields", () => {
    const out = run(
      "let hits = 0;\n" +
        "function read(x: number) {\n" +
        "  const box = { get value() { hits++; return x; } };\n" +
        "  return box.value + box.value;\n" +
        "}\n" +
        "globalThis.__r = read(4) + hits;",
    );
    expect(evalResult(out.code)).toBe(10);
    expect(applied(out).length).toBe(0);
  });

  it("inlines a void statement body over pure arguments", () => {
    const out = run(
      "function step(values: number[], amount: number) {\n" +
        "  for (let i = 0; i < values.length; i++) values[i] += amount;\n" +
        "}\n" +
        "const xs = [1, 2, 3];\n" +
        "step(xs, 4);\n" +
        "globalThis.__r = xs[0] + xs[1] + xs[2];",
    );
    expect(evalResult(out.code)).toBe(18);
    expect(applied(out).length).toBe(1);
    expect(applied(out)[0]?.evidence).toMatchObject({ shape: "void-body" });
    expect(out.code).not.toContain("step(xs");
  });

  it("does NOT inline a void helper that reassigns a parameter", () => {
    const out = run(
      "function step(x: number) {\n" +
        "  x += 1;\n" +
        "  globalThis.__r = x;\n" +
        "}\n" +
        "step(3);",
    );
    expect(evalResult(out.code)).toBe(4);
    expect(applied(out).length).toBe(0);
  });

  it("does NOT inline a void helper when its result is used", () => {
    const out = run(
      "function step(values: number[]) {\n" +
        "  values[0] += 1;\n" +
        "}\n" +
        "const xs = [1];\n" +
        "globalThis.__r = step(xs);",
    );
    expect(evalResult(out.code)).toBeUndefined();
    expect(applied(out).length).toBe(0);
  });

  it("does NOT inline a void helper with var locals", () => {
    const out = run(
      "function step(values: number[]) {\n" +
        "  var amount = 1;\n" +
        "  values[0] += amount;\n" +
        "}\n" +
        "const xs = [1];\n" +
        "step(xs);\n" +
        "globalThis.__r = xs[0];",
    );
    expect(evalResult(out.code)).toBe(2);
    expect(applied(out).length).toBe(0);
  });

  it("does NOT inline a void helper that captures a parameter", () => {
    const out = run(
      "let fn: () => number;\n" +
        "function step(x: number) {\n" +
        "  fn = () => x;\n" +
        "}\n" +
        "let n = 3;\n" +
        "step(n);\n" +
        "n = 5;\n" +
        "globalThis.__r = fn();",
    );
    expect(evalResult(out.code)).toBe(3);
    expect(applied(out).length).toBe(0);
  });

  it("inlines a single-use parameter with an impure argument without double evaluation", () => {
    const out = run(
      "let c = 0;\n" +
        "function inc() { c++; return c; }\n" +
        "function plusOne(x: number) { return x + 1; }\n" +
        "globalThis.__r = plusOne(inc()) + c;",
    );
    expect(evalResult(out.code)).toBe(3);
    expect(applied(out).length).toBe(1);
    expect(applied(out)[0]?.evidence).toMatchObject({ argumentMode: "single-use" });
  });

  it("does NOT inline an unused parameter with an impure argument", () => {
    const out = run(
      "let c = 0;\n" +
        "function inc() { c++; return c; }\n" +
        "function ignore(x: number) { return 1; }\n" +
        "globalThis.__r = ignore(inc()) + c;",
    );
    expect(evalResult(out.code)).toBe(2);
    expect(applied(out).length).toBe(0);
  });

  it("inlines an if-condition helper with impure arguments by temping them once", () => {
    const out = run(
      "let hits = 0;\n" +
        "function next() { hits++; return { v: hits }; }\n" +
        "function less(a: { v: number }, b: { v: number }) { return a.v < b.v; }\n" +
        "function f() {\n" +
        "  let out = 0;\n" +
        "  if (less(next(), next())) out = hits;\n" +
        "  return out + hits;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(4);
    expect(applied(out).length).toBe(1);
    expect(applied(out)[0]?.evidence).toMatchObject({ argumentMode: "if-condition-temps" });
    expect(out.code).toContain("_hyloArg");
  });

  it("inlines a variable-initializer helper with impure arguments by prefixing temps", () => {
    const out = run(
      "let hits = 0;\n" +
        "function next() { hits++; return { v: hits }; }\n" +
        "function sum(a: { v: number }, b: { v: number }) { return a.v + b.v; }\n" +
        "function f() {\n" +
        "  const value = sum(next(), next());\n" +
        "  return value + hits;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(5);
    expect(applied(out).length).toBe(1);
    expect(applied(out)[0]?.evidence).toMatchObject({ argumentMode: "statement-prefix" });
    expect(out.code).toContain("_hyloArg");
    expect(out.code).not.toContain("sum(next");
  });

  it("inlines a return helper with impure arguments by prefixing temps", () => {
    const out = run(
      "let hits = 0;\n" +
        "function next() { hits++; return { v: hits }; }\n" +
        "function sum(a: { v: number }, b: { v: number }) { return a.v + b.v; }\n" +
        "function f() {\n" +
        "  return sum(next(), next()) + hits;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(5);
    expect(applied(out).length).toBe(0);

    const directReturn = run(
      "let hits = 0;\n" +
        "function next() { hits++; return { v: hits }; }\n" +
        "function sum(a: { v: number }, b: { v: number }) { return a.v + b.v; }\n" +
        "function f() {\n" +
        "  return sum(next(), next());\n" +
        "}\n" +
        "globalThis.__r = f() + hits;",
    );
    expect(evalResult(directReturn.code)).toBe(5);
    expect(applied(directReturn).length).toBe(1);
    expect(applied(directReturn)[0]?.evidence).toMatchObject({ argumentMode: "statement-prefix" });
  });

  it("does NOT temp impure arguments when the call is nested in a larger expression", () => {
    const out = run(
      "let hits = 0;\n" +
        "function next() { hits++; return { v: hits }; }\n" +
        "function less(a: { v: number }, b: { v: number }) { return a.v < b.v; }\n" +
        "globalThis.__r = less(next(), next()) ? hits : 0;",
    );
    expect(evalResult(out.code)).toBe(2);
    expect(applied(out).length).toBe(0);
  });

  it("does NOT inline a function with a free variable", () => {
    const out = run(
      "const K = 100;\n" +
        "function addK(x: number) { return x + K; }\n" +
        "globalThis.__r = addK(5);",
    );
    expect(evalResult(out.code)).toBe(105);
    expect(applied(out).length).toBe(0);
  });

  it("does NOT inline a call with an impure argument (no double-evaluation)", () => {
    const out = run(
      "let c = 0;\n" +
        "function inc() { c++; return c; }\n" +
        "function twice(x: number) { return x + x; }\n" +
        "globalThis.__r = twice(inc());",
    );
    // inc() runs once -> c = 1, twice(1) = 2. Inlining would run inc() twice.
    expect(evalResult(out.code)).toBe(2);
    expect(applied(out).length).toBe(0);
  });
});

describe("inlining keeps what a call guarantees", () => {
  const cases: readonly [name: string, code: string, fileName?: string][] = [
    [
      "an object argument is created once",
      "function same(a: object) { return a === a; }\nfunction probe() { return same({}); }",
    ],
    [
      "a local of the helper is created once",
      "function pair(a: number) { const t = [a]; return [t, t]; }\n" +
        "function probe() { const r = pair(1); return r[0] === r[1]; }",
    ],
    [
      "a returned closure keeps the value it was called with",
      "function later(a: number) { return () => a; }\n" +
        "function probe() { let x = 1; const read = later(x); x = 2; return read(); }",
    ],
    [
      "a returned closure does not re-run its argument",
      "function later(a: number) { return () => a; }\n" +
        "function probe() { let n = 0; const read = later(n++); read(); read(); return n; }",
    ],
    [
      "this is the helper's own",
      "function self() { return [this]; }\n" +
        "function probe() { const o = { m() { return self()[0] === undefined; } }; return o.m(); }",
      "probe.js",
    ],
    [
      "an async helper returns a promise",
      "async function next(a: number) { return a + 1; }\nfunction probe() { return typeof next(1); }",
    ],
    [
      "a generator helper does not run when called",
      "function* mark(a: { x: number }) { a.x = 1; }\n" +
        "function probe() { const o = { x: 0 }; mark(o); return o.x; }",
    ],
    [
      "a caller name equal to a helper local is not captured",
      "function swap(list: number[], i: number) { const tmp = list[0]!; list[0] = list[i]!; list[i] = tmp; }\n" +
        "function probe() { const tmp = [1, 2]; swap(tmp, 1); return tmp; }",
    ],
    [
      "a void helper reads its argument once, before its own writes",
      "function set(o: { a: number; b: number }, v: number) { o.a = 1; o.b = v; }\n" +
        "function probe() { const p = { a: 5, b: 0 }; set(p, p.a); return p.b; }",
    ],
    [
      "a void helper stores one object argument, not a copy per use",
      "function both(o: { a?: object; b?: object }, v: object) { o.a = v; o.b = v; }\n" +
        "function probe() { const o: { a?: object; b?: object } = {}; both(o, {}); return o.a === o.b; }",
    ],
    [
      "a shorthand property in a void helper names the parameter",
      "function put(o: { box?: { v: number } }, v: number) { o.box = { v }; }\n" +
        "function probe() { const p: { box?: { v: number } } = {}; put(p, 3); return p; }",
    ],
    [
      "an earlier argument is read before a later one runs (declaration)",
      "function add(a: number, b: number) { return a + b; }\n" +
        "function probe() { let n = 1; const bump = () => { n = 10; return 1; }; const r = add(n, bump()); return r; }",
    ],
    [
      "an earlier argument is read before a later one runs (if condition)",
      "function over(a: number, b: number) { return a + b > 5; }\n" +
        "function probe() { let n = 1; const bump = () => { n = 10; return 1; }; if (over(n, bump())) return 1; return 0; }",
    ],
    [
      "a reassigned function is not the declared one",
      "function f(a) { return a + 1; }\n" +
        "function probe() { f = function (a) { return a + 100; }; return f(1); }",
      "probe.js",
    ],
    [
      "the last of two declarations is the one called",
      "function probe() { function f(a) { return 1 + a; } function f(a) { return 2 + a; } return f(0); }",
      "probe.js",
    ],
    [
      "an argument is evaluated even when the helper never reads it",
      "function pick(a: number) { return false && a; }\nfunction probe() { let n = 0; pick(n++); return n; }",
    ],
    [
      "every field of an object argument is evaluated",
      "function getX(p: { x: number; y: number }) { return p.x; }\n" +
        "function probe() { let n = 0; getX({ x: 1, y: n++ }); return n; }",
    ],
    [
      "a returned method is called without a receiver",
      "function getF(p: { f: () => boolean }) { return p.f; }\n" +
        "function probe() { const o = { f() { return (this as unknown) === undefined; } }; return getF(o)(); }",
    ],
    [
      "a getter declared by defineProperty runs once",
      "class C { constructor() { this.n = 0; } }\n" +
        'Object.defineProperty(C.prototype, "bump", { get() { return ++this.n; } });\n' +
        "function twice(a) { return a + a; }\n" +
        "function probe() { const c = new C(); return twice(c.bump); }",
      "probe.js",
    ],
  ];
  it.each(cases)("%s", (_name, code, fileName) => {
    differential(code, [inlinePass], fileName ? { fileName } : {});
  });

  it("still inlines with a temporary where one is needed", () => {
    const { applied, result } = differential(
      "function add(a: number, b: number) { return a + b; }\n" +
        "function probe() { let n = 1; const bump = () => { n = 10; return 1; }; const r = add(n, bump()); return r; }",
      [inlinePass],
    );
    expect(applied).toEqual(["inline"]);
    expect(result.code).not.toContain("add(n");
  });
});

describe("inlining after another pass rewrote the caller", () => {
  it("leaves a call alone when its statement is no longer the parsed one", () => {
    const { applied } = differential(
      "function isPos(a: number) { return a > 0; }\nfunction g(i: number) { return i - 1; }\n" +
        "function probe() { let t = 0; for (let i = 0; i < 3; i++) { if (isPos(g(i))) t++; } return t; }",
      defaultOptimizationPasses,
    );
    expect(applied).toContain("loop-unroll");
  });
});
