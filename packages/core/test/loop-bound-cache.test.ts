import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { loopBoundCachePass } from "../src/passes/loop-bound-cache.ts";

function run(code: string) {
  return transform(
    { code, fileName: "s.ts" },
    { createOracle: createStradaOracle, passes: [loopBoundCachePass] },
  );
}

function evalResult(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  new Function(code)();
  return g.__r;
}

function decisions(
  out: { decisions: readonly DecisionRecord[] },
  status: string,
): DecisionRecord[] {
  return out.decisions.filter((d) => d.optimization === "loop-bound-cache" && d.status === status);
}

describe("loop-bound cache", () => {
  it("caches a stable local array length bound", () => {
    const out = run(
      "function f() {\n" +
        "  const xs: number[] = [1, 2, 3, 4, 5];\n" +
        "  let sum = 0;\n" +
        "  for (let i = 0; i < xs.length; i++) { sum += xs[i]!; }\n" +
        "  return sum;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(15);
    expect(out.code).toContain("_hyloLen");
    expect(decisions(out, "applied").length).toBe(1);
    expect(decisions(out, "applied")[0]?.proof?.stages.map((s) => s.stage)).toContain(
      "body-stability",
    );
    expect(decisions(out, "applied")[0]?.proof?.stages.map((s) => s.stage)).toContain(
      "pre-loop-privacy",
    );
  });

  it("caches a stable length bound declared in a dominating outer statement list", () => {
    const out = run(
      "function f(flag: boolean) {\n" +
        "  const xs: number[] = [1, 2, 3];\n" +
        "  let sum = 0;\n" +
        "  if (flag) {\n" +
        "    for (let i = 0; i < xs.length; i++) { sum += xs[i]!; }\n" +
        "  }\n" +
        "  return sum;\n" +
        "}\n" +
        "globalThis.__r = f(true) + ':' + f(false);",
    );
    expect(evalResult(out.code)).toBe("6:0");
    expect(out.code).toContain("_hyloLen");
    expect(decisions(out, "applied").length).toBe(1);
    expect(decisions(out, "applied")[0]?.proof?.stages.map((s) => s.stage)).toContain(
      "pre-loop-privacy",
    );
  });

  it("does not cache when the loop mutates the array length", () => {
    const out = run(
      "function f() {\n" +
        "  const xs: number[] = [1, 2, 3];\n" +
        "  let sum = 0;\n" +
        "  for (let i = 0; i < xs.length; i++) { xs.push(i); sum += xs[i]!; }\n" +
        "  return sum;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(out.code).not.toContain("_hyloLen");
    expect(decisions(out, "applied").length).toBe(0);
    expect(decisions(out, "skipped")[0]?.reason).toContain("mutate");
  });

  it("does not cache when the array escapes through a call argument", () => {
    const out = run(
      "function touch(xs: number[]): void { xs.push(4); }\n" +
        "function f() {\n" +
        "  const xs: number[] = [1, 2, 3];\n" +
        "  let sum = 0;\n" +
        "  for (let i = 0; i < xs.length; i++) { touch(xs); sum += xs[i]!; }\n" +
        "  return sum;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(out.code).not.toContain("_hyloLen");
    expect(decisions(out, "applied").length).toBe(0);
    expect(decisions(out, "skipped")[0]?.reason).toContain("escape");
  });

  it("does not cache when the array escapes before the loop", () => {
    const out = run(
      "function touch(xs: number[]): void { xs.push(4); }\n" +
        "function f() {\n" +
        "  const xs: number[] = [1, 2, 3];\n" +
        "  touch(xs);\n" +
        "  let sum = 0;\n" +
        "  for (let i = 0; i < xs.length; i++) { sum += xs[i]!; }\n" +
        "  return sum;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(10);
    expect(out.code).not.toContain("_hyloLen");
    expect(decisions(out, "applied").length).toBe(0);
    expect(decisions(out, "skipped")[0]?.reason).toContain("before the loop");
  });

  it("does not cache when the array is aliased before the loop", () => {
    const out = run(
      "function f() {\n" +
        "  const xs: number[] = [1, 2, 3];\n" +
        "  const alias = xs;\n" +
        "  let sum = 0;\n" +
        "  for (let i = 0; i < xs.length; i++) { sum += alias[i]!; }\n" +
        "  return sum;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(6);
    expect(out.code).not.toContain("_hyloLen");
    expect(decisions(out, "applied").length).toBe(0);
    expect(decisions(out, "skipped")[0]?.reason).toContain("aliased");
  });

  it("does not cache nested loops when the array is aliased on the ancestor path", () => {
    const out = run(
      "function f(flag: boolean) {\n" +
        "  const xs: number[] = [1, 2, 3];\n" +
        "  const alias = xs;\n" +
        "  let sum = 0;\n" +
        "  if (flag) {\n" +
        "    for (let i = 0; i < xs.length; i++) { sum += xs[i]!; }\n" +
        "  }\n" +
        "  alias.push(4);\n" +
        "  return sum + alias.length;\n" +
        "}\n" +
        "globalThis.__r = f(true);",
    );
    expect(evalResult(out.code)).toBe(10);
    expect(out.code).not.toContain("_hyloLen");
    expect(decisions(out, "applied").length).toBe(0);
    expect(decisions(out, "skipped")[0]?.reason).toContain("aliased");
  });

  it("does not cache when the loop aliases the array", () => {
    const out = run(
      "function f() {\n" +
        "  const xs: number[] = [1, 2, 3];\n" +
        "  let sum = 0;\n" +
        "  for (let i = 0; i < xs.length; i++) { const alias = xs; alias.push(i); sum += xs[i]!; }\n" +
        "  return sum;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(out.code).not.toContain("_hyloLen");
    expect(decisions(out, "applied").length).toBe(0);
    expect(decisions(out, "skipped")[0]?.reason).toContain("alias");
  });

  it("does not cache parameter or externally supplied length bounds", () => {
    const out = run(
      "function f(xs: number[]) {\n" +
        "  let sum = 0;\n" +
        "  for (let i = 0; i < xs.length; i++) { sum += xs[i]!; }\n" +
        "  return sum;\n" +
        "}\n" +
        "globalThis.__r = f([1, 2, 3]);",
    );
    expect(evalResult(out.code)).toBe(6);
    expect(out.code).not.toContain("_hyloLen");
    expect(decisions(out, "skipped")[0]?.reason).toContain("local const array literal");
  });
});
