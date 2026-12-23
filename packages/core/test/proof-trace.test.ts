import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { scratchElisionPass } from "../src/passes/scratch-elision.ts";

function decisionsFor(code: string): DecisionRecord[] {
  return [
    ...transform(
      { code, fileName: "s.ts" },
      { createOracle: createStradaOracle, passes: [scratchElisionPass] },
    ).decisions,
  ].filter((d) => d.optimization === "scratch-elision");
}

describe("proof-trace decision records (maximum effort before skip)", () => {
  it("records every candidate with a proof trace and exact blocking predicate", () => {
    const decisions = decisionsFor(
      "function sink(o: { x: number }) { return o.x; }\n" +
        "function f() {\n" +
        "  const a = { x: 1 };\n" +
        "  const ua = a.x + a.x;\n" + // a: elidable
        "  const b = { x: 2 };\n" +
        "  return sink(b) + ua;\n" + // b: escapes via call argument
        "}\n" +
        "function g() {\n" +
        "  const c = { x: 3, m: function () { return this.x; } };\n" +
        "  return c.m();\n" + // c: called as a method
        "}\n" +
        "globalThis.__r = f() + g();",
    );

    const applied = decisions.filter((d) => d.status === "applied");
    const skipped = decisions.filter((d) => d.status === "skipped");

    // Candidate coverage: three object allocations considered, every one recorded.
    expect(decisions.length).toBe(3);
    expect(applied.length).toBe(1);
    expect(skipped.length).toBe(2);

    // Every record carries a proof trace.
    expect(decisions.every((d) => d.proof !== undefined)).toBe(true);

    // Applied: all stages pass, no blocking predicate.
    expect(applied[0]?.proof?.blockingPredicate).toBeUndefined();
    expect(applied[0]?.proof?.stages.every((s) => s.result === "pass")).toBe(true);

    // Skipped: each names the exact predicate that blocked it, never a bare
    // "cannot prove".
    for (const d of skipped) {
      expect(d.proof?.blockingPredicate).toBeTruthy();
      expect(d.proof?.stages.some((s) => s.result === "fail")).toBe(true);
    }
    const predicates = skipped.map((d) => d.proof?.blockingPredicate ?? "");
    expect(predicates).toContain("escapes via a call argument");
    expect(predicates.some((p) => p.includes("method"))).toBe(true);
  });
});
