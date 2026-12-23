import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import {
  commandBufferSroaPass,
  hoistReusePass,
  inlinePass,
  loopBoundCachePass,
  loopUnrollPass,
  simplifyPass,
  shapeStabilizationPass,
  scratchElisionPass,
  transform,
} from "@hylo/core";

const FULL_PIPELINE = [
  shapeStabilizationPass,
  commandBufferSroaPass,
  scratchElisionPass,
  hoistReusePass,
  loopBoundCachePass,
  loopUnrollPass,
  inlinePass,
  simplifyPass,
];

function emit(code: string, passes: typeof FULL_PIPELINE): string {
  return transform(
    { code, fileName: "type-violating-corpus.ts" },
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

describe("type-violating input corpus", () => {
  it("preserves behavior under representative invalid runtime inputs", () => {
    const corpus = [
      [
        "scratch and inline over string/null inputs",
        "function add(a: number, b: number): number { return (a as any) + (b as any); }\n" +
          "function f(a: number, b: number) {\n" +
          "  const d = { x: add(a, b), y: (a as any) == null ? 'nil' : a };\n" +
          "  return String(d.x) + ':' + String(d.y);\n" +
          "}\n" +
          "globalThis.__r = [f('4' as any, 2 as any), f(null as any, 1 as any)].join('|');",
      ],
      [
        "shape and reflection under boolean-like values",
        "function f(c: boolean) {\n" +
          "  const o: { x: number; y?: number } = {};\n" +
          "  o.x = 1;\n" +
          "  if (c) o.y = 2;\n" +
          "  return [o.x, o.y].join(':');\n" +
          "}\n" +
          "globalThis.__r = [f('' as any), f('yes' as any)].join('|');",
      ],
      [
        "loop-unroll with string arithmetic",
        "function f(v: number) {\n" +
          "  const N = 3;\n" +
          "  let s: any = v as any;\n" +
          "  for (let i = 0; i < N; i++) { s += i as any; }\n" +
          "  return s;\n" +
          "}\n" +
          "globalThis.__r = f('x' as any);",
      ],
      [
        "hoist-reuse with non-retaining invalid payload",
        "function read(o: { v: number }) { return String(o.v); }\n" +
          "function f() {\n" +
          "  let s = '';\n" +
          "  for (let i = 0; i < 3; i++) {\n" +
          "    const o = { v: i === 1 ? ('bad' as any) : i };\n" +
          "    s += read(o);\n" +
          "  }\n" +
          "  return s;\n" +
          "}\n" +
          "globalThis.__r = f();",
      ],
      [
        "throws stay throws",
        "function f(o: { x: number }) {\n" +
          "  const d = { x: o.x };\n" +
          "  return d.x;\n" +
          "}\n" +
          "globalThis.__r = f(undefined as any);",
      ],
    ] as const;

    for (const [name, source] of corpus) {
      const baseline = run(emit(source, []));
      const optimized = run(emit(source, FULL_PIPELINE));
      expect(optimized, name).toEqual(baseline);
    }
  }, 20_000);
});
