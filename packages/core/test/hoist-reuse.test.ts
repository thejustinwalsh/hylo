import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { hoistReusePass } from "../src/passes/hoist-reuse.ts";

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
