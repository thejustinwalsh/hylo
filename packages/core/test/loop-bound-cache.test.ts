import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { createLoopBoundCachePass, loopBoundCachePass } from "../src/passes/loop-bound-cache.ts";
import { differential } from "./differential.ts";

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

describe("a cached bound stays the array's length", () => {
  const cases: readonly [name: string, body: string][] = [
    [
      "the loop step shortens the array",
      "const a = [1, 2, 3, 4]; let c = 0; for (let i = 0; i < a.length; i++, a.pop()) { c++; } return c;",
    ],
    [
      "a method reached by a string key shortens the array",
      'const a: any = [1, 2, 3, 4]; let c = 0; for (let i = 0; i < a.length; i++) { a["pop"](); c++; } return c;',
    ],
    [
      "a function declared after the loop grows the array",
      "const a = [1, 2]; let c = 0; for (let i = 0; i < a.length; i++) { if (i < 3) grow(); c++; } function grow() { a.push(0); } return c;",
    ],
    [
      "an object holding the array grows it",
      "const a = [1, 2]; let c = 0; for (let i = 0; i < a.length; i++) { const o = { a: a }; if (i < 3) o.a.push(0); c++; } return c;",
    ],
    [
      "a constructor grows the array",
      "class M { constructor(x: number[]) { if (x.length < 5) x.push(0); } }\n" +
        "const a = [1, 2]; let c = 0; for (let i = 0; i < a.length; i++) { new M(a); c++; } return c;",
    ],
  ];
  it.each(cases)("%s", (_name, body) => {
    const { applied } = differential(`function probe() { ${body} }`, [loopBoundCachePass]);
    expect(applied).toEqual([]);
  });

  it("still caches when the array is only read", () => {
    const { applied } = differential(
      "function probe() { const a = [1, 2, 3]; let t = 0; for (let i = 0; i < a.length; i++) { t += a[i]!; } return t + a.length; }",
      [loopBoundCachePass],
    );
    expect(applied).toEqual(["loop-bound-cache"]);
  });

  // Spreading asks Array.prototype for the iterator, which another module can replace.
  const spread =
    "function probe() { const a = [1, 2, 3]; let t = 0; for (let i = 0; i < a.length; i++) { t += a[i]! + [...a].length; } return t + a.length; }";
  it("leaves the bound alone when a use goes through Array.prototype", () => {
    expect(differential(spread, [loopBoundCachePass]).applied).toEqual([]);
  });
  it("caches through Array.prototype when the caller vouches for it", () => {
    const pass = createLoopBoundCachePass({ builtinPrototypes: true });
    expect(differential(spread, [pass]).applied).toEqual(["loop-bound-cache"]);
  });
});
