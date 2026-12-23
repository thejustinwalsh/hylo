import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { Pass } from "../src/pass.ts";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { inlinePass } from "../src/passes/inline.ts";
import { loopUnrollPass } from "../src/passes/loop-unroll.ts";

function decisions(code: string, pass: Pass, optimization: string): DecisionRecord[] {
  return [
    ...transform({ code, fileName: "s.ts" }, { createOracle: createStradaOracle, passes: [pass] })
      .decisions,
  ].filter((d) => d.optimization === optimization);
}

describe("supporting-pass completeness (proof traces)", () => {
  it("inline records a skip with a blocking predicate for a non-inlinable local call", () => {
    const skipped = decisions(
      "const K = 100;\n" +
        "function addK(x: number) { return x + K; }\n" +
        "globalThis.__r = addK(5);",
      inlinePass,
      "inline",
    ).filter((d) => d.status === "skipped");
    expect(skipped.length).toBeGreaterThanOrEqual(1);
    expect(skipped.some((d) => d.proof?.blockingPredicate?.includes("single-return"))).toBe(true);
  });

  it("loop-unroll records a skip with a blocking predicate for a break in the body", () => {
    const skipped = decisions(
      "function f() {\n" +
        "  let s = 0;\n" +
        "  for (let i = 0; i < 4; i++) { if (i === 2) break; s += i; }\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
      loopUnrollPass,
      "loop-unroll",
    ).filter((d) => d.status === "skipped");
    expect(skipped.length).toBe(1);
    expect(skipped[0]?.proof?.blockingPredicate).toContain("break");
  });

  it("loop-unroll records a skip for a non-literal trip-count bound", () => {
    const skipped = decisions(
      "function f(a: number[]) {\n" +
        "  let s = 0;\n" +
        "  for (let i = 0; i < a.length; i++) { s += a[i]!; }\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f([1, 2, 3]);",
      loopUnrollPass,
      "loop-unroll",
    ).filter((d) => d.status === "skipped");
    expect(skipped.some((d) => d.proof?.blockingPredicate?.includes("integer literal"))).toBe(true);
  });
});
