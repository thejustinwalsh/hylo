import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { hoistReusePass } from "../src/passes/hoist-reuse.ts";
import { defaultOptimizationPasses } from "../src/default-passes.ts";
import { differential } from "./differential.ts";

function run(code: string) {
  return transform(
    { code, fileName: "s.ts" },
    { createOracle: createStradaOracle, passes: [hoistReusePass] },
  );
}

function evalResult(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  new Function(code)();
  return g.__r;
}

function applied(out: { decisions: readonly DecisionRecord[] }): DecisionRecord[] {
  return out.decisions.filter((d) => d.optimization === "hoist-reuse" && d.status === "applied");
}

describe("hoist-to-scratch reuse", () => {
  it("hoists a per-iteration allocation passed to a non-retaining call", () => {
    const out = run(
      "function readOnly(p: { v: number }) { return p.v; }\n" +
        "function f() {\n" +
        "  let total = 0;\n" +
        "  for (let i = 0; i < 4; i++) {\n" +
        "    const o = { v: i };\n" +
        "    total += readOnly(o);\n" +
        "  }\n" +
        "  return total;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(6); // 0 + 1 + 2 + 3
    expect(out.code).toContain("__hylo_h0");
    expect(out.code).not.toContain("const o =");
    const a = applied(out);
    expect(a.length).toBe(1);
    expect(a[0]?.evidence).toMatchObject({
      tier: 3,
      keys: ["v"],
      profitability: { score: 12 },
    });
  });

  it("does NOT hoist when the call may retain the object (would alias)", () => {
    const out = run(
      "const store: { v: number }[] = [];\n" +
        "function keep(p: { v: number }) { store.push(p); }\n" +
        "function f() {\n" +
        "  for (let i = 0; i < 3; i++) {\n" +
        "    const o = { v: i };\n" +
        "    keep(o);\n" +
        "  }\n" +
        "  return store.reduce((a, b) => a + b.v, 0);\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    // Three distinct objects keep their own v: 0 + 1 + 2 = 3. Reusing one instance
    // would alias all three to v = 2 and give 6.
    expect(evalResult(out.code)).toBe(3);
    expect(applied(out).length).toBe(0);
  });

  it("does NOT hoist when there is no call (scalar replacement's job)", () => {
    const out = run(
      "function f() {\n" +
        "  for (let i = 0; i < 3; i++) {\n" +
        "    const o = { v: i };\n" +
        "    if (i === 1) return o.v;\n" +
        "  }\n" +
        "  return -1;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(1);
    expect(applied(out).length).toBe(0);
  });
});

describe("hoisting keeps each iteration's object apart", () => {
  const use = "function use(p: { x: number }) { if (p.x) { return 1; } return 0; }\n";
  const cases: readonly [name: string, code: string][] = [
    [
      "a closure keeps its own iteration's fields",
      use +
        "function probe() { const fns: (() => number)[] = []; for (let i = 0; i < 3; i++) { const v = { x: i }; use(v); fns.push(() => v.x); } return fns.map((f) => f()); }",
    ],
    [
      "a field added in one iteration is absent in the next",
      use +
        "function probe() { const out: unknown[] = []; for (let i = 0; i < 3; i++) { const v: { x: number; tag?: number } = { x: i }; if (i === 0) v.tag = 1; out.push(v.tag); use(v); } return out; }",
    ],
    [
      "two objects in one loop each get a scratch",
      use +
        "function probe() { let t = 0; for (let i = 0; i < 3; i++) { const a = { x: i }; const b = { x: i + 1 }; t += use(a) + use(b); } return t; }",
    ],
    [
      "a key that is not an identifier",
      use +
        'function probe() { let t = 0; for (let i = 0; i < 3; i++) { const a = { "a-b": i, x: 1 }; t += use(a); } return t; }',
    ],
    [
      "a callee closure keeps the object",
      "const fns: (() => number)[] = [];\nfunction keep(p: { x: number }) { fns.push(() => p.x); }\n" +
        "function probe() { fns.length = 0; for (let i = 0; i < 3; i++) { const v = { x: i }; keep(v); } return fns.map((f) => f()); }",
    ],
    [
      "a callee returns the object through ||",
      "function pick(p: object, d: object | null) { if (d) { return d; } return p || d; }\n" +
        "function probe() { const kept: unknown[] = []; for (let i = 0; i < 3; i++) { const v = { x: i }; kept.push(pick(v, null)); } return kept; }",
    ],
    [
      "a callee keeps the object through arguments",
      "const kept: unknown[] = [];\nfunction keep(p: object) { kept.push(arguments[0]); }\n" +
        "function probe() { kept.length = 0; for (let i = 0; i < 3; i++) { const v = { x: i }; keep(v); } return kept; }",
    ],
    [
      "a callee keeps the object through a default parameter",
      "const kept: unknown[] = [];\nfunction keep(p: object, q = p) { kept.push(q); }\n" +
        "function probe() { kept.length = 0; for (let i = 0; i < 3; i++) { const v = { x: i }; keep(v); } return kept; }",
    ],
    [
      "a callee adds a field",
      "function mark(p: { x: number; seen?: boolean }) { if (p.seen) { p.x = -1; } p.seen = true; }\n" +
        "function probe() { const out: number[] = []; for (let i = 0; i < 3; i++) { const v: { x: number; seen?: boolean } = { x: i }; mark(v); out.push(v.x); } return out; }",
    ],
    [
      "a function field keeps the name its key gave it",
      use +
        'function probe() { let s = ""; for (let i = 0; i < 2; i++) { const v = { x: i, f: () => 1 }; use(v); s += v.f.name; } return s; }',
    ],
  ];
  it.each(cases)("%s", (_name, code) => {
    differential(code, [hoistReusePass]);
  });

  it("hoists both objects of one loop", () => {
    const { applied } = differential(cases[2]![1], [hoistReusePass]);
    expect(applied).toEqual(["hoist-reuse", "hoist-reuse"]);
  });

  it("picks a scratch name no earlier round used", () => {
    const { applied } = differential(
      use +
        "function probe(n: number = 3) { let t = 0; for (let i = 0; i < n; i++) { const v = { x: i }; t += use(v); for (let j = 0; j < n; j++) { const w = { x: j }; t += use(({ a: w }).a) + v.x; } } return t; }",
      defaultOptimizationPasses,
      { strategy: "fixpoint" },
    );
    expect(applied.filter((name) => name === "hoist-reuse").length).toBeGreaterThan(1);
  });
});
