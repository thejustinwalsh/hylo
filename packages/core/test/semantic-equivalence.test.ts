import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import {
  hoistReusePass,
  inlinePass,
  loopBoundCachePass,
  loopUnrollPass,
  shapeStabilizationPass,
  simplifyPass,
  scratchElisionPass,
  transform,
} from "@hylo/core";

const FULL_PIPELINE = [
  shapeStabilizationPass,
  scratchElisionPass,
  hoistReusePass,
  loopBoundCachePass,
  loopUnrollPass,
  inlinePass,
  simplifyPass,
];

function emit(code: string, passes: typeof FULL_PIPELINE): string {
  return transform(
    { code, fileName: "semantic-equivalence.ts" },
    { createOracle: createStradaOracle, passes },
  ).code;
}

function run(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  try {
    new Function(code)();
    return { kind: "value", value: g.__r };
  } catch (error) {
    return {
      kind: "throw",
      name: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

describe("CompileCat-style semantic equivalence surface", () => {
  const cases = [
    [
      "statement-prefix temps do not collide with user bindings",
      "let hits = 0;\n" +
        "function next() { hits++; return { v: hits }; }\n" +
        "function sum(a: { v: number }, b: { v: number }) { return a.v + b.v; }\n" +
        "function f() {\n" +
        "  const _hyloArg_1 = { v: 1000 };\n" +
        "  const value = sum(next(), next());\n" +
        "  return value + _hyloArg_1.v + hits;\n" +
        "}\n" +
        "globalThis.__r = f();",
    ],
    [
      "scratch scalar names do not collide with user bindings",
      "function f() {\n" +
        "  const __hylo_s0_x = 99;\n" +
        "  const scratch = { x: 1, y: 2 };\n" +
        "  return scratch.x + scratch.y + __hylo_s0_x;\n" +
        "}\n" +
        "globalThis.__r = f();",
    ],
    [
      "shadowed bindings keep the original resolution path",
      "function pair(x: number, y: number) { return { x, y }; }\n" +
        "function f(x: number) {\n" +
        "  const out = pair(x + 1, x + 2);\n" +
        "  { const x = 100; globalThis.__shadow = x; }\n" +
        "  return out.x * 10 + out.y;\n" +
        "}\n" +
        "globalThis.__r = f(3);",
    ],
    [
      "flow-sensitive helper chains stay equivalent",
      "function dot(ax: number, ay: number, bx: number, by: number) { return ax * bx + ay * by; }\n" +
        "function len2(x: number, y: number) { return dot(x, y, x, y); }\n" +
        "function f(flag: boolean) {\n" +
        "  let x = flag ? 3 : 4;\n" +
        "  let y = flag ? 5 : 6;\n" +
        "  if (!flag) { x += 1; y += 1; }\n" +
        "  return len2(x, y);\n" +
        "}\n" +
        "globalThis.__r = f(true) + ':' + f(false);",
    ],
    [
      "loop-bound temps do not collide with user bindings",
      "function f() {\n" +
        "  const xs = [1, 2, 3, 4];\n" +
        "  const _hyloLen_1 = 50;\n" +
        "  let s = _hyloLen_1;\n" +
        "  for (let i = 0; i < xs.length; i++) s += xs[i]!;\n" +
        "  return s;\n" +
        "}\n" +
        "globalThis.__r = f();",
    ],
  ] as const;

  it.each(cases)("%s", (_name, source) => {
    const baseline = run(emit(source, []));
    const optimized = run(emit(source, FULL_PIPELINE));
    expect(optimized).toEqual(baseline);
  });
});
