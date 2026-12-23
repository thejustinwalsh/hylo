import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { loopUnrollPass } from "../src/passes/loop-unroll.ts";

function run(code: string) {
  return transform(
    { code, fileName: "s.ts" },
    { createOracle: createStradaOracle, passes: [loopUnrollPass] },
  );
}

function evalResult(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  new Function(code)();
  return g.__r;
}

function decisions(
  out: {
    decisions: readonly DecisionRecord[];
  },
  status: string,
): DecisionRecord[] {
  return out.decisions.filter((d) => d.optimization === "loop-unroll" && d.status === status);
}

describe("loop unrolling", () => {
  it("unrolls a small static loop and replaces the index with a constant", () => {
    const out = run(
      "function f() {\n" +
        "  let s = 0;\n" +
        "  for (let i = 0; i < 4; i++) { s += i; }\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(6); // 0 + 1 + 2 + 3
    expect(out.code).not.toContain("for (");
    expect(decisions(out, "applied").length).toBe(1);
    expect(decisions(out, "applied")[0]?.evidence).toMatchObject({ tripCount: 4 });
  });

  it("unrolls when the bound is a local immutable numeric constant", () => {
    const out = run(
      "function f() {\n" +
        "  const N = 4;\n" +
        "  let s = 0;\n" +
        "  for (let i = 0; i < N; i++) { s += i; }\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(6);
    expect(out.code).not.toContain("for (");
    expect(decisions(out, "applied").length).toBe(1);
  });

  it("unrolls when the bound is pure integer arithmetic over constants", () => {
    const out = run(
      "function f() {\n" +
        "  const TWO = 2;\n" +
        "  let s = 0;\n" +
        "  for (let i = 0; i < TWO + 2; i += 1) { s += i; }\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(6);
    expect(out.code).not.toContain("for (");
    expect(decisions(out, "applied").length).toBe(1);
  });

  it("does NOT unroll when the bound is mutable", () => {
    const out = run(
      "function f() {\n" +
        "  let n = 4;\n" +
        "  let s = 0;\n" +
        "  for (let i = 0; i < n; i++) { s += i; }\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(6);
    expect(out.code).toContain("for (");
    expect(decisions(out, "applied").length).toBe(0);
    expect(decisions(out, "skipped")[0]?.reason).toContain("local constant");
  });

  it("does NOT unroll a loop containing break", () => {
    const out = run(
      "function f() {\n" +
        "  let s = 0;\n" +
        "  for (let i = 0; i < 4; i++) { if (i === 2) break; s += i; }\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(1); // 0 + 1, then break
    expect(out.code).toContain("for (");
    expect(decisions(out, "applied").length).toBe(0);
  });

  it("does NOT unroll when the index is captured by a closure", () => {
    const out = run(
      "function f() {\n" +
        "  const fns: (() => number)[] = [];\n" +
        "  for (let i = 0; i < 3; i++) { fns.push(() => i); }\n" +
        "  return fns[0]() + fns[1]() + fns[2]();\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(3); // 0 + 1 + 2
    expect(decisions(out, "applied").length).toBe(0);
  });

  it("lints a static loop that is too large to unroll", () => {
    const out = run(
      "function f() {\n" +
        "  let s = 0;\n" +
        "  for (let i = 0; i < 100; i++) { s += i; }\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(4950);
    expect(decisions(out, "applied").length).toBe(0);
    const lint = decisions(out, "skipped");
    expect(lint.length).toBe(1);
    expect(lint[0]?.reason).toContain("exceeds the unroll limit");
  });
});
