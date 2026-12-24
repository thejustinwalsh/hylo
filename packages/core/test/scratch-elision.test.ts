import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { createScratchElisionPass, scratchElisionPass } from "../src/passes/scratch-elision.ts";
import { differential } from "./differential.ts";

function run(code: string, pass = scratchElisionPass) {
  return transform(
    { code, fileName: "s.ts" },
    { createOracle: createStradaOracle, passes: [pass] },
  );
}

// A field the literal does not define is looked up on Object.prototype. Tests
// of such objects state that nothing was added there.
const trusting = createScratchElisionPass({ builtinPrototypes: true });

function evalResult(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  new Function(code)();
  return g.__r;
}

function applied(out: { decisions: readonly DecisionRecord[] }): DecisionRecord[] {
  return out.decisions.filter(
    (d) => d.optimization === "scratch-elision" && d.status === "applied",
  );
}

function skipped(out: { decisions: readonly DecisionRecord[] }): DecisionRecord[] {
  return out.decisions.filter(
    (d) => d.optimization === "scratch-elision" && d.status === "skipped",
  );
}

describe("scratch elision — tier 1 (provable object literal)", () => {
  it("scalar-replaces a local object and preserves behavior", () => {
    const out = run(
      "function f(a: number, b: number) {\n" +
        "  const d = { x: a - b, y: a + b };\n" +
        "  return d.x * d.x + d.y;\n" +
        "}\n" +
        "globalThis.__r = f(5, 3);",
    );
    expect(evalResult(out.code)).toBe(12);
    expect(out.code).toContain("__hylo_s0_x");
    expect(out.code).not.toContain("d.x");
    expect(applied(out).length).toBe(1);
    expect(applied(out)[0]?.evidence).toMatchObject({
      keys: ["x", "y"],
      tier: 1,
      profitability: { score: 6 },
    });
  });

  it("preserves side effects exactly even when initializers are impure", () => {
    // The soundness proof for dropping the purity precondition: scalar
    // replacement renames, it does not move or elide, so each impure initializer
    // runs exactly once, in order.
    const out = run(
      "let n = 0;\n" +
        "function inc() { n++; return n; }\n" +
        "function f() { const d = { x: inc(), y: inc() }; return d.y * 10 + d.x; }\n" +
        "globalThis.__r = f();",
    );
    // x = inc() = 1, y = inc() = 2, result = 2*10 + 1 = 21, inc ran twice.
    expect(evalResult(out.code)).toBe(21);
    expect(applied(out).length).toBe(1);
  });

  it("handles member writes via the let binding", () => {
    const out = run(
      "function f() {\n" +
        "  const d = { x: 1 };\n" +
        "  d.x = d.x + 5;\n" +
        "  return d.x;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(6);
    expect(out.code).toContain("let __hylo_s0_x");
  });

  it("scalar-replaces a let-bound object when the binding is not reassigned", () => {
    const out = run(
      "function f() {\n" +
        "  let d = { x: 1, y: 2 };\n" +
        "  d.x = d.x + 5;\n" +
        "  return d.x + d.y;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(8);
    expect(out.code).not.toContain("let d =");
    expect(applied(out).length).toBe(1);
  });

  it("chooses scalar names that do not collide with existing locals", () => {
    const out = run(
      "function f() {\n" +
        "  let __hylo_s0_x = 99;\n" +
        "  const d = { x: 1 };\n" +
        "  return d.x + __hylo_s0_x;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(100);
    expect(out.code).toContain("__hylo_s0_x_1");
  });

  it("scalar-replaces static computed keys and literal element access", () => {
    const out = run(
      "function f() {\n" +
        "  const d = { ['x']: 1, 0: 2 };\n" +
        "  d['x'] = d['x'] + d[0];\n" +
        "  return d['x'] + d[0];\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(5);
    expect(out.code).not.toContain("d['x']");
    expect(out.code).not.toContain("d[0]");
    expect(applied(out).length).toBe(1);
    expect(applied(out)[0]?.evidence).toMatchObject({ keys: ["x", "0"] });
  });
});

describe("scratch elision — tier 2 (incremental construction)", () => {
  it("scalar-replaces an empty object built field by field", () => {
    const out = run(
      "function f() {\n" +
        "  const o = {} as { a: number; b: number };\n" +
        "  o.a = 1;\n" +
        "  o.b = o.a + 2;\n" +
        "  return o.a + o.b;\n" +
        "}\n" +
        "globalThis.__r = f();",
      trusting,
    );
    expect(evalResult(out.code)).toBe(4); // a=1, b=3 -> 4
    const a = applied(out);
    expect(a.length).toBe(1);
    expect(a[0]?.evidence).toMatchObject({ tier: 2 });
  });

  it("scalar-replaces a split declaration and object-literal assignment", () => {
    const out = run(
      "function f() {\n" +
        "  let o: { a: number; b: number };\n" +
        "  o = { a: 1, b: 2 };\n" +
        "  o.b = o.b + o.a;\n" +
        "  return o.a + o.b;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(4);
    expect(out.code).toContain("let o;");
    expect(out.code).not.toContain("o = {");
    expect(applied(out).length).toBe(1);
  });

  it("scalar-replaces split empty-object construction built field by field", () => {
    const out = run(
      "function f() {\n" +
        "  let o: { a: number; b: number };\n" +
        "  o = {} as { a: number; b: number };\n" +
        "  o.a = 1;\n" +
        "  o.b = o.a + 2;\n" +
        "  return o.a + o.b;\n" +
        "}\n" +
        "globalThis.__r = f();",
      trusting,
    );
    expect(evalResult(out.code)).toBe(4);
    expect(out.code).not.toContain("o.a = 1");
    expect(applied(out).length).toBe(1);
  });
});

describe("tuple SROA", () => {
  it("scalar-replaces a local tuple literal and preserves static element behavior", () => {
    const out = run(
      "function f() {\n" +
        "  const pair = [1, 2];\n" +
        "  pair[0] = pair[0] + 5;\n" +
        "  return pair[0] + pair[1] + pair.length;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(10);
    expect(out.code).toContain("__hylo_t");
    expect(out.code).not.toContain("pair[0]");
    expect(
      out.decisions.filter((d) => d.optimization === "tuple-sroa" && d.status === "applied").length,
    ).toBe(1);
  });

  it("preserves tuple initializer side effects in order", () => {
    const out = run(
      "let n = 0;\n" +
        "function inc() { n++; return n; }\n" +
        "function f() { const xs = [inc(), inc()]; return xs[1] * 10 + xs[0] + n; }\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(23);
    expect(
      out.decisions.filter((d) => d.optimization === "tuple-sroa" && d.status === "applied").length,
    ).toBe(1);
  });

  it("does NOT scalar-replace a tuple with a dynamic index", () => {
    const out = run(
      "function f(i: number) {\n" +
        "  const xs = [1, 2];\n" +
        "  return xs[i];\n" +
        "}\n" +
        "globalThis.__r = f(1);",
    );
    expect(evalResult(out.code)).toBe(2);
    expect(
      out.decisions.filter((d) => d.optimization === "tuple-sroa" && d.status === "applied").length,
    ).toBe(0);
    expect(out.decisions.find((d) => d.optimization === "tuple-sroa")?.reason).toContain(
      "dynamic tuple index",
    );
  });

  it("does NOT scalar-replace a tuple that escapes", () => {
    const out = run(
      "function f() { const xs = [1, 2]; return xs; }\n" + "globalThis.__r = f()[0];",
    );
    expect(evalResult(out.code)).toBe(1);
    expect(
      out.decisions.filter((d) => d.optimization === "tuple-sroa" && d.status === "applied").length,
    ).toBe(0);
    expect(out.decisions.find((d) => d.optimization === "tuple-sroa")?.reason).toContain(
      "escapes via return",
    );
  });
});

describe("scratch elision — correctness guards", () => {
  it("does NOT scalar-replace an object whose method is called (this-binding)", () => {
    const out = run(
      "function f() {\n" +
        "  const o = { x: 5, f: function () { return this.x; } };\n" +
        "  return o.f();\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(5); // not broken
    expect(applied(out).length).toBe(0);
  });

  it("does NOT touch an object that escapes by return", () => {
    const out = run("function f() { const d = { x: 1 }; return d; }\n" + "globalThis.__r = f().x;");
    expect(evalResult(out.code)).toBe(1);
    expect(applied(out).length).toBe(0);
  });

  it("does NOT touch a reflectively observed object", () => {
    const out = run(
      "function f() { const d = { x: 1 }; return Object.keys(d).length; }\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(1);
    expect(applied(out).length).toBe(0);
  });

  it("does NOT scalar-replace a let-bound object when the binding is reassigned", () => {
    const out = run(
      "function f() {\n" +
        "  let d = { x: 1 };\n" +
        "  d = { x: 2 };\n" +
        "  return d.x;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(2);
    expect(applied(out).length).toBe(0);
    expect(skipped(out)[0]?.reason).toContain("not a property access");
  });

  it("does NOT scalar-replace split construction when a field is read before assignment", () => {
    const out = run(
      "function f() {\n" +
        "  let d: { x: number } | undefined;\n" +
        "  const before = d?.x ?? 0;\n" +
        "  d = { x: 2 };\n" +
        "  return before + d.x;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(2);
    expect(applied(out).length).toBe(0);
    expect(skipped(out)[0]?.reason).toContain("before split construction assignment");
  });

  it("does NOT scalar-replace nonliteral dynamic element access", () => {
    const out = run(
      "function f(k: string) {\n" +
        "  const d = { x: 1 };\n" +
        "  return d[k];\n" +
        "}\n" +
        "globalThis.__r = f('x');",
    );
    expect(evalResult(out.code)).toBe(1);
    expect(applied(out).length).toBe(0);
    expect(skipped(out)[0]?.reason).toContain("dynamic property access");
  });
});

describe("scratch elision — tiers 3 and 4 (assert and lint)", () => {
  it("lints a per-iteration allocation that escapes (tier 4)", () => {
    const out = run(
      "function g(o: { v: number }) { return o.v; }\n" +
        "function f() {\n" +
        "  let s = 0;\n" +
        "  for (let i = 0; i < 3; i++) {\n" +
        "    const o = { v: i };\n" +
        "    s += g(o);\n" +
        "  }\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(3); // 0 + 1 + 2
    expect(applied(out).length).toBe(0);
    const s = skipped(out);
    expect(s.length).toBe(1);
    expect(s[0]?.reason).toContain("escapes via a call argument");
    expect(s[0]?.evidence).toMatchObject({ tier: 4 });
  });

  it("records the developer assertion and suppresses the lint (tier 3)", () => {
    const out = run(
      "function g(o: { v: number }) { return o.v; }\n" +
        "function f() {\n" +
        "  let s = 0;\n" +
        "  for (let i = 0; i < 3; i++) {\n" +
        "    // @hylo reuse\n" +
        "    const o = { v: i };\n" +
        "    s += g(o);\n" +
        "  }\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(3);
    const s = skipped(out);
    expect(s.length).toBe(1);
    expect(s[0]?.reason).toContain("developer asserted reuse");
    expect(s[0]?.evidence).toMatchObject({ tier: 3 });
  });
});

describe("scalars stand only for fields the object really has", () => {
  const cases: readonly [name: string, code: string, fileName?: string][] = [
    [
      "an object assigned inside a nested block",
      "function probe() { let v: any; let c = 1; if (c) { v = { x: 1 }; } return v.x; }",
    ],
    [
      "an object assigned inside a loop",
      "function probe() { let v: any; for (let i = 0; i < 3; i++) { v = { x: i }; } return v.x; }",
    ],
    [
      "a method inherited from Object.prototype",
      "function probe() { const v = { x: 1 }; return typeof v.toString + v.x; }",
      "probe.js",
    ],
    [
      "a field inherited through __proto__",
      "function probe() { const p = { y: 5 }; const v = { __proto__: p, x: 1 }; return v.y + v.x; }",
      "probe.js",
    ],
    [
      "a function field is named after its key",
      "function probe() { const v = { f: () => 1 }; return v.f.name; }",
      "probe.js",
    ],
    [
      "a function assigned to a field has no name",
      "function probe() { const v = { x: 1 }; v.g = function () {}; return v.g.name + v.x; }",
      "probe.js",
    ],
    [
      "a function in an array has no name",
      "function probe() { const t = [() => 1, 2]; return t[0].name + t[1]; }",
      "probe.js",
    ],
  ];
  it.each(cases)("%s", (_name, code, fileName) => {
    const { applied } = differential(code, [scratchElisionPass], fileName ? { fileName } : {});
    expect(applied).toEqual([]);
  });
});
