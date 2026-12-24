import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { inlinePass } from "../src/passes/inline.ts";
import { simplifyPass } from "../src/passes/simplify.ts";
import { differential } from "./differential.ts";

function run(code: string, passes = [simplifyPass]) {
  return transform({ code, fileName: "simplify.ts" }, { createOracle: createStradaOracle, passes });
}

function evalResult(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  new Function(code)();
  return g.__r;
}

function decisions(out: { decisions: readonly DecisionRecord[] }, optimization: string) {
  return out.decisions.filter((decision) => decision.optimization === optimization);
}

describe("simplify", () => {
  it("folds literal-only numeric and boolean expressions", () => {
    const out = run(
      "function f() {\n" +
        "  const n = (1 + 2) * 3;\n" +
        "  const b = (2 < 3) === true;\n" +
        "  return b ? n : 0;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(9);
    expect(decisions(out, "constant-fold").length).toBeGreaterThanOrEqual(3);
  });

  it("removes unused pure local declarations inside functions", () => {
    const out = run(
      "function f() {\n" +
        "  const dead = 1 + 2;\n" +
        "  let alsoDead = { x: 1, y: 2 };\n" +
        "  return 4;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(4);
    expect(decisions(out, "dead-code-elimination").length).toBe(2);
    expect(out.code).not.toContain("dead");
  });

  it("scalarizes an immediate local object field read", () => {
    const out = run(
      "function f() {\n" + "  return ({ x: 1 + 2, y: 4 }).x;\n" + "}\n" + "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(3);
    expect(decisions(out, "return-local-scalarization").length).toBe(1);
    expect(out.code).not.toContain("({");
  });

  it("scalarizes an inline-exposed return-local object field read", () => {
    const out = run(
      "function make(x: number, y: number) { return { x, y }; }\n" +
        "globalThis.__r = make(3, 4).x;",
      [inlinePass, simplifyPass],
    );
    expect(evalResult(out.code)).toBe(3);
    expect(decisions(out, "return-local-scalarization").length).toBe(1);
    expect(out.code).not.toContain(".x");
  });

  it("does not scalarize an object field read when another field is effectful", () => {
    const out = run(
      "let hits = 0;\n" +
        "function side() { hits++; return 2; }\n" +
        "function f() { return ({ x: 1, y: side() }).x + hits; }\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(2);
    expect(decisions(out, "return-local-scalarization").length).toBe(0);
    expect(out.code).toContain("side()");
  });

  it("keeps effectful unused locals", () => {
    const out = run(
      "let hits = 0;\n" +
        "function side() { hits++; return 1; }\n" +
        "function f() { const dead = side(); return hits; }\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(1);
    expect(decisions(out, "dead-code-elimination").length).toBe(0);
    expect(out.code).toContain("side()");
  });

  it("does not remove locals from direct eval scopes", () => {
    const out = run(
      "function f() {\n" +
        "  const observed = 7;\n" +
        "  return eval('observed');\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(7);
    expect(decisions(out, "dead-code-elimination").length).toBe(0);
  });

  it("respects no-transform islands", () => {
    const out = run(
      "// @hylo no-transform\n" +
        "function f() {\n" +
        "  const n = 1 + 2;\n" +
        "  return n;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(3);
    expect(out.decisions.length).toBe(0);
    expect(out.code).toContain("1 + 2");
  });
});

describe("dead code that can throw is kept", () => {
  it("keeps an unused read of a binding that is not initialized yet", () => {
    differential(
      'function probe() { try { const a = b; } catch (e) { return "threw"; } const b = 1; return "ok"; }',
      [simplifyPass],
      { fileName: "probe.js" },
    );
  });

  it("still removes an unused copy of an initialized binding", () => {
    const { applied, result } = differential(
      "function probe(p: number) { const b = 1; const a = b; const c = p; return 2; }",
      [simplifyPass],
    );
    expect(applied.filter((name) => name === "dead-code-elimination").length).toBe(2);
    expect(result.code).not.toMatch(/const [ac] /);
  });
});
