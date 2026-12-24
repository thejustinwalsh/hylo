import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { createShapeStabilizationPass } from "../src/passes/shape-stabilization.ts";

// Every fold stands on Object.prototype holding no setter and no read-only
// property. These tests state that, and check the rest of the proof.
const shapeStabilizationPass = createShapeStabilizationPass({ builtinPrototypes: true });
import { differential } from "./differential.ts";

function run(code: string) {
  return transform(
    { code, fileName: "s.ts" },
    { createOracle: createStradaOracle, passes: [shapeStabilizationPass] },
  );
}

function evalResult(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  new Function(code)();
  return g.__r;
}

function applied(out: { decisions: readonly DecisionRecord[] }): DecisionRecord[] {
  return out.decisions.filter(
    (d) => d.optimization === "shape-stabilization" && d.status === "applied",
  );
}

function skipped(out: { decisions: readonly DecisionRecord[] }): DecisionRecord[] {
  return out.decisions.filter(
    (d) => d.optimization === "shape-stabilization" && d.status === "skipped",
  );
}

describe("shape stabilization — tier 1 (non-escaping, unobserved)", () => {
  it("folds field-by-field construction into one literal", () => {
    const out = run(
      "function f() {\n" +
        "  const o = {};\n" +
        "  o.x = 1;\n" +
        "  o.y = 2;\n" +
        "  return o.x + o.y;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(3);
    expect(out.code).not.toContain("o.x = 1");
    const a = applied(out);
    expect(a.length).toBe(1);
    expect(a[0]?.evidence).toMatchObject({
      keys: ["x", "y"],
      tier: 1,
      profitability: { score: 6 },
    });
  });

  it("folds a conditional field into a ternary (the spec example)", () => {
    const out = run(
      "function f(c: boolean) {\n" +
        "  const o: { x: number; z?: number } = {};\n" +
        "  o.x = 1;\n" +
        "  if (c) o.z = 3;\n" +
        "  return (o.z === undefined ? 0 : o.z) + o.x;\n" +
        "}\n" +
        "globalThis.__r = f(false) * 100 + f(true);",
    );
    // f(false) = 0 + 1 = 1, f(true) = 3 + 1 = 4 -> 104
    expect(evalResult(out.code)).toBe(104);
    expect(applied(out).length).toBe(1);
  });

  it("folds matching if/else field construction into conditional values", () => {
    const out = run(
      "function f(c: boolean) {\n" +
        "  const o: { x: number; y: number } = {};\n" +
        "  if (c) {\n" +
        "    o.x = 1;\n" +
        "    o.y = 2;\n" +
        "  } else {\n" +
        "    o.x = 3;\n" +
        "    o.y = 4;\n" +
        "  }\n" +
        "  return o.x * 10 + o.y;\n" +
        "}\n" +
        "globalThis.__r = f(true) * 100 + f(false);",
    );
    expect(evalResult(out.code)).toBe(1234);
    expect(out.code).not.toContain("o.x = 1");
    const a = applied(out);
    expect(a.length).toBe(1);
    expect(a[0]?.evidence).toMatchObject({
      keys: ["x", "y"],
      fieldStates: ["branch-assigned", "branch-assigned"],
    });
  });

  it("keeps reflective enumeration stable for matching if/else fields", () => {
    const out = run(
      "function f(c: boolean) {\n" +
        "  const o: { x: number; y: number } = {};\n" +
        "  if (c) {\n" +
        "    o.x = 1;\n" +
        "    o.y = 2;\n" +
        "  } else {\n" +
        "    o.x = 3;\n" +
        "    o.y = 4;\n" +
        "  }\n" +
        "  return Object.keys(o).join(',') + ':' + (o.x + o.y);\n" +
        "}\n" +
        "globalThis.__r = f(false) + '|' + f(true);",
    );
    expect(evalResult(out.code)).toBe("x,y:7|x,y:3");
    expect(applied(out).length).toBe(1);
  });

  it("stabilizes objects passed to a read-only callee after construction", () => {
    const out = run(
      "function read(o: { x: number; y: number }) { return o.x + o.y; }\n" +
        "function f() {\n" +
        "  const o: { x: number; y: number } = {};\n" +
        "  o.x = 1;\n" +
        "  o.y = 2;\n" +
        "  return read(o);\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(3);
    expect(applied(out).length).toBe(1);
    expect(out.code).not.toContain("o.x = 1");
  });

  it("stabilizes objects read by a callee inside a loop after construction", () => {
    const out = run(
      "function read(o: { x: number; y: number }, scale: number) { return o.x * scale + o.y; }\n" +
        "function f() {\n" +
        "  const o: { x: number; y: number } = {};\n" +
        "  o.x = 2;\n" +
        "  o.y = 3;\n" +
        "  let sum = 0;\n" +
        "  for (let i = 0; i < 4; i++) sum += read(o, i + 1);\n" +
        "  return sum;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(32);
    expect(applied(out).length).toBe(1);
    expect(out.code).not.toContain("o.x = 2");
  });

  it("folds static element writes into one up-front shape", () => {
    const out = run(
      "function f() {\n" +
        "  const o: { x: number; y: number; 0: number } = {} as { x: number; y: number; 0: number };\n" +
        '  o["x"] = 1;\n' +
        "  o[0] = 2;\n" +
        "  o.y = 3;\n" +
        '  return o["x"] + o[0] + o.y;\n' +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(6);
    const a = applied(out);
    expect(a.length).toBe(1);
    expect(a[0]?.evidence).toMatchObject({ keys: ["x", "0", "y"] });
  });

  it("folds split assignment construction into one assigned shape", () => {
    const out = run(
      "function read(o: { x: number; y: number }) { return o.x * 10 + o.y; }\n" +
        "function f() {\n" +
        "  let o: { x: number; y: number };\n" +
        "  o = {} as { x: number; y: number };\n" +
        "  o.x = 4;\n" +
        "  o.y = 5;\n" +
        "  return read(o);\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(45);
    expect(out.code).not.toContain("o.x = 4");
    const a = applied(out);
    expect(a.length).toBe(1);
    expect(a[0]?.evidence).toMatchObject({ keys: ["x", "y"] });
  });

  it("blocks split construction when reflection observes before close", () => {
    const out = run(
      "function f() {\n" +
        "  let o: Record<string, number>;\n" +
        "  o = {};\n" +
        "  o.x = 1;\n" +
        "  const keys = Object.keys(o).join(',');\n" +
        "  o.y = 2;\n" +
        "  return keys + ':' + (o.x + o.y);\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe("x:3");
    expect(applied(out).length).toBe(1);
    expect(out.code).not.toContain("o.x = 1");
    expect(out.code).toContain("o.y = 2");
  });

  it("folds across a pure interleaved statement", () => {
    const out = run(
      "function f() {\n" +
        "  const o = {};\n" +
        "  1 + 2;\n" +
        "  o.x = 1;\n" +
        "  o.y = 3;\n" +
        "  return o.x + o.y;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(4);
    expect(out.code).not.toContain("o.x = 1");
    const a = applied(out);
    expect(a.length).toBe(1);
    expect(a[0]?.evidence).toMatchObject({
      keys: ["x", "y"],
      fieldStates: ["initialized", "initialized"],
    });
  });

  it("sequences an effectful interleaved statement before the moved field initialization", () => {
    const out = run(
      "let n = 0;\n" +
        "function bump() { n++; return n; }\n" +
        "function f() {\n" +
        "  const o = {};\n" +
        "  bump();\n" +
        "  o.x = n;\n" +
        "  return o.x;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(1);
    expect(applied(out).length).toBe(1);
    expect(out.code).toContain("bump(), n");
  });

  it("folds across unrelated effectful expression barriers by sequencing them in the literal", () => {
    const out = run(
      "function f() {\n" +
        "  let seed = 1;\n" +
        "  function next() { seed = seed * 3 + 1; return seed; }\n" +
        "  const o: { x: number; y: number; z: number } = {};\n" +
        "  o.x = seed;\n" +
        "  seed = next();\n" +
        "  o.y = seed;\n" +
        "  seed = next();\n" +
        "  o.z = seed;\n" +
        "  return o.x + o.y * 10 + o.z * 100 + seed * 1000;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(14341);
    expect(applied(out).length).toBe(1);
    expect(out.code).not.toContain("o.x =");
    expect(out.code).toContain("seed = next(), seed");
  });

  it("stabilizes unconditional fields when reflection is after construction closes", () => {
    const out = run(
      "function f() {\n" +
        "  const o: Record<string, number> = {};\n" +
        "  o.x = 1;\n" +
        "  o.y = 2;\n" +
        "  return Object.keys(o).join(',') + ':' + (o.x + o.y);\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe("x,y:3");
    expect(applied(out).length).toBe(1);
    expect(out.code).not.toContain("o.x = 1");
  });

  it("stabilizes the proven prefix when reflection stops further field-state collection", () => {
    const out = run(
      "function f() {\n" +
        "  const o: Record<string, number> = {};\n" +
        "  o.x = 1;\n" +
        "  const keys = Object.keys(o).join(',');\n" +
        "  o.y = 2;\n" +
        "  return keys + ':' + (o.x + o.y);\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe("x:3");
    expect(applied(out).length).toBe(1);
    expect(out.code).not.toContain("o.x = 1");
    expect(out.code).toContain("o.y = 2");
  });

  it("does not stabilize conditional fields when reflection is after construction closes", () => {
    const out = run(
      "function f(c: boolean) {\n" +
        "  const o: { x: number; z?: number } = {};\n" +
        "  o.x = 1;\n" +
        "  if (c) o.z = 2;\n" +
        "  return Object.keys(o).join(',');\n" +
        "}\n" +
        "globalThis.__r = f(false) + '|' + f(true);",
    );
    expect(evalResult(out.code)).toBe("x|x,z");
    expect(applied(out).length).toBe(0);
    expect(skipped(out)[0]?.reason).toContain("conditional shape stabilization");
  });

  it("does not stabilize conditional fields passed to a reflective sink", () => {
    const out = run(
      "function reflect(o: object) { return Object.keys(o).join(','); }\n" +
        "function f(c: boolean) {\n" +
        "  const o: { x: number; z?: number } = {};\n" +
        "  o.x = 1;\n" +
        "  if (c) o.z = 2;\n" +
        "  return reflect(o);\n" +
        "}\n" +
        "globalThis.__r = f(false) + '|' + f(true);",
    );
    expect(evalResult(out.code)).toBe("x|x,z");
    expect(applied(out).length).toBe(0);
    expect(skipped(out)[0]?.reason).toContain("conditional shape stabilization");
  });

  it("does not fold mismatched if/else construction shapes", () => {
    const out = run(
      "function f(c: boolean) {\n" +
        "  const o: { x?: number; y?: number } = {};\n" +
        "  if (c) {\n" +
        "    o.x = 1;\n" +
        "  } else {\n" +
        "    o.y = 2;\n" +
        "  }\n" +
        "  return Object.keys(o).join(',');\n" +
        "}\n" +
        "globalThis.__r = f(false) + '|' + f(true);",
    );
    expect(evalResult(out.code)).toBe("y|x");
    expect(applied(out).length).toBe(0);
    expect(out.code).toContain("o.x = 1");
    expect(skipped(out).length).toBe(0);
  });

  it("does not duplicate an effectful branch condition for multi-field construction", () => {
    const out = run(
      "let n = 0;\n" +
        "function pick() { n++; return true; }\n" +
        "function f() {\n" +
        "  const o: { x: number; y: number } = {};\n" +
        "  if (pick()) {\n" +
        "    o.x = 1;\n" +
        "    o.y = 2;\n" +
        "  } else {\n" +
        "    o.x = 3;\n" +
        "    o.y = 4;\n" +
        "  }\n" +
        "  return o.x + o.y + n;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(4);
    expect(applied(out).length).toBe(0);
    expect(out.code).toContain("if (pick())");
  });
});

describe("shape stabilization — tier 3 (escaping, asserted)", () => {
  it("stabilizes an escaping object the developer asserts is monomorphic", () => {
    const out = run(
      "interface P { x: number; z?: number }\n" +
        "function make(c: boolean): P {\n" +
        "  // @hylo monomorphic\n" +
        "  const o: P = {};\n" +
        "  o.x = 1;\n" +
        "  if (c) o.z = 2;\n" +
        "  return o;\n" +
        "}\n" +
        "const a = make(false), b = make(true);\n" +
        "globalThis.__r = [a.x, b.x, a.z, b.z];",
    );
    // Values preserved; the reflective footprint of `z` is intentionally changed
    // (now always present, set to undefined when the condition is false), which is
    // out of contract under 9.1 because the object is asserted never enumerated.
    expect(evalResult(out.code)).toEqual([1, 1, undefined, 2]);
    const a = applied(out);
    expect(a.length).toBe(1);
    expect(a[0]?.evidence).toMatchObject({ tier: 3 });
  });
});

describe("shape stabilization — tier 4 (lint)", () => {
  it("stabilizes unconditional construction that escapes only by return", () => {
    const out = run(
      "function make() {\n" +
        "  const o: { x: number; y: number } = {};\n" +
        "  o.x = 1;\n" +
        "  o.y = 2;\n" +
        "  return o;\n" +
        "}\n" +
        "const r = make();\n" +
        "globalThis.__r = Object.keys(r).join(',') + ':' + (r.x + r.y);",
    );
    expect(evalResult(out.code)).toBe("x,y:3");
    expect(applied(out).length).toBe(1);
    expect(applied(out)[0]?.evidence).toMatchObject({ tier: 1 });
  });

  it("stabilizes a field initialized from earlier pure fields", () => {
    const out = run(
      "function make() {\n" +
        "  const a = 2, b = 1;\n" +
        "  const o: { x: number; y: number; z: number } = {};\n" +
        "  o.x = a * 3 + 1;\n" +
        "  o.y = b * 5 + 2;\n" +
        "  o.z = o.x - o.y;\n" +
        "  return o;\n" +
        "}\n" +
        "const r = make();\n" +
        "globalThis.__r = [r.x, r.y, r.z, Object.keys(r).join(',')];",
    );
    expect(evalResult(out.code)).toEqual([7, 7, 0, "x,y,z"]);
    expect(applied(out).length).toBe(1);
    expect(out.code).toContain("z:");
  });

  it("lints an escaping object with no assertion", () => {
    const out = run(
      "function make(c: boolean) {\n" +
        "  const o: { x: number; z?: number } = {};\n" +
        "  o.x = 1;\n" +
        "  if (c) o.z = 2;\n" +
        "  return o;\n" +
        "}\n" +
        "globalThis.__r = make(true).x;",
    );
    expect(evalResult(out.code)).toBe(1);
    expect(applied(out).length).toBe(0);
    const s = skipped(out);
    expect(s.length).toBe(1);
    expect(s[0]?.reason).toContain("escapes");
    expect(s[0]?.evidence).toMatchObject({ tier: 4 });
  });

  it("stabilizes unconditional construction before later reflective observation", () => {
    const out = run(
      "function f() {\n" +
        "  const o: Record<string, number> = {};\n" +
        "  o.x = 1;\n" +
        "  let s = '';\n" +
        "  for (const k in o) s += k;\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe("x");
    expect(applied(out).length).toBe(1);
  });
});

describe("folding fields into the literal is not observable", () => {
  const cases: readonly [name: string, code: string, fileName?: string][] = [
    [
      "a hoisted function reads the object while a field is computed",
      "function probe() { const o: any = {}; o.x = helper(); function helper() { return o.y === undefined ? 1 : 2; } return o; }",
    ],
    [
      "a hoisted function reads the object between two statements",
      "function probe() { const log: any[] = []; const o: any = {}; log.push(peek()); o.x = 1; function peek() { return o.x; } return [o, log]; }",
    ],
    [
      "a field that aliases another field stays the same array",
      "function probe() { const o: any = { pos: [0, 0] }; o.alias = o.pos; return o.alias === o.pos; }",
    ],
    [
      "a field read keeps the value the field had, not the variable's later value",
      "function probe() { let n = 1; const bump = () => { n = 5; }; const o: any = { x: n }; bump(); o.y = o.x; return o; }",
    ],
    [
      "hasOwnProperty tells an absent field from an undefined one",
      'function probe(c: boolean = false) { const o: any = {}; o.x = 1; if (c) o.z = 2; return o.hasOwnProperty("z"); }',
    ],
    [
      "a field value that flips the branch condition",
      "function probe() { let c = true; const flip = () => { c = false; return 1; }; const o: any = {}; if (c) { o.a = flip(); o.b = 2; } else { o.a = 3; o.b = 4; } return [o.a, o.b]; }",
    ],
    [
      "a handler sees the object that was assigned before the throw",
      'function thrower(): number { throw new Error("x"); }\n' +
        "function probe() { let o: any; try { o = {}; o.x = thrower(); } catch (e) { return o.x === undefined; } return 0; }",
    ],
    [
      "a closure reads the newly assigned object while a field is computed",
      "function probe() { let o: any = { y: 7 }; const peek = () => o.y; o = {}; o.x = peek(); return o.x; }",
    ],
    [
      "a function assigned to a field has no name",
      "function probe() { const o = {}; o.f = function () {}; return o.f.name; }",
      "probe.js",
    ],
    [
      "an assignment reaches a setter on the literal's prototype",
      "function probe() { const log = []; const P = { set x(v) { log.push(v); } }; const o = { __proto__: P }; o.x = 5; return [log, Object.keys(o)]; }",
      "probe.js",
    ],
  ];
  it.each(cases)("%s", (_name, code, fileName) => {
    differential(code, [shapeStabilizationPass], fileName ? { fileName } : {});
  });
});
