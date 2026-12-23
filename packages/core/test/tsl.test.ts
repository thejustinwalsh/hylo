import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import {
  type HyloConfig,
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

const ALL_PASSES = [
  shapeStabilizationPass,
  commandBufferSroaPass,
  scratchElisionPass,
  hoistReusePass,
  loopBoundCachePass,
  loopUnrollPass,
  inlinePass,
  simplifyPass,
];

function emit(code: string, passes: typeof ALL_PASSES, config?: Partial<HyloConfig>): string {
  return transform(
    { code, fileName: "tsl.ts" },
    { createOracle: createStradaOracle, passes, config },
  ).code;
}

function execGraph(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__graph;
  new Function(code)();
  return g.__graph;
}

// The mandatory TSL shader-shape gate (spec 12.3, 13.1). TSL is JavaScript that
// builds a shader node graph through effectful calls designed to LOOK like pure
// value math. The hazard is that a purity misjudgment elides or reorders a node-
// registering call and silently changes the shader. Our transforms never elide or
// reorder a call (they rename or fold in place, preserving evaluation order and
// count), so the constructed graph must be byte-identical before and after.
describe("TSL shader-shape gate", () => {
  it("never elides or reorders effectful builder calls under the full pipeline", () => {
    const source = [
      "const graph: string[] = [];",
      "function node(op: string, a: number, b: number): number {",
      "  graph.push(op + '(' + a + ',' + b + ')');",
      "  return graph.length - 1;",
      "}",
      "function build(): number {",
      "  const v = { r: node('add', 1, 2), g: node('mul', 3, 4) };",
      "  const o: { a: number; b?: number } = {};",
      "  o.a = node('sub', 5, 6);",
      "  o.b = node('div', 7, 8);",
      "  for (let i = 0; i < 3; i++) { node('iter', i, i); }",
      "  return v.r + v.g + o.a + (o.b as number);",
      "}",
      "build();",
      "(globalThis as Record<string, unknown>).__graph = graph.join('|');",
    ].join("\n");

    // Golden: the same source emitted with no optimization passes (type-erased
    // only). Optimized: the same source through the full pipeline. Both are valid
    // JS, so any elision or reorder shows up as a graph difference.
    const golden = execGraph(emit(source, []));
    const optimized = execGraph(emit(source, ALL_PASSES));

    expect(optimized).toBe(golden);
    expect(typeof golden).toBe("string");
    // Sanity: the graph really did record every effectful call, in order.
    expect(golden).toBe("add(1,2)|mul(3,4)|sub(5,6)|div(7,8)|iter(0,0)|iter(1,1)|iter(2,2)");
  });

  it("leaves configured DSL entry-point call trees untouched while optimizing app code", () => {
    const source = [
      "const graph: string[] = [];",
      "function node(op: string, a: number, b: number): number {",
      "  graph.push(op + '(' + a + ',' + b + ')');",
      "  return graph.length - 1;",
      "}",
      "function shaderHelper(): number {",
      "  const d = { x: node('helper', 1, 2) };",
      "  return d.x;",
      "}",
      "function buildShader(): number {",
      "  const o: { a: number; b?: number } = {};",
      "  o.a = node('a', 3, 4);",
      "  o.b = shaderHelper();",
      "  for (let i = 0; i < 3; i++) { node('iter', i, i); }",
      "  return o.a + (o.b as number);",
      "}",
      "function gameLogic(): number {",
      "  const d = { x: 10, y: 20 };",
      "  return d.x + d.y;",
      "}",
      "buildShader();",
      "(globalThis as Record<string, unknown>).__graph = graph.join('|') + '|' + gameLogic();",
    ].join("\n");

    const optimized = emit(source, ALL_PASSES, { noTransformEntryPoints: ["buildShader"] });
    expect(optimized).toContain("const d = { x: node('helper', 1, 2) };");
    expect(optimized).toContain("o.a = node('a', 3, 4);");
    expect(optimized).toContain("for (let i = 0; i < 3; i++)");
    expect(optimized).toContain("__hylo_s0_x");
    expect(optimized).toContain("__hylo_s0_y");

    expect(execGraph(optimized)).toBe("a(3,4)|helper(1,2)|iter(0,0)|iter(1,1)|iter(2,2)|30");
  });

  it("honors a @hylo no-transform directive on a DSL entry point", () => {
    const source = [
      "const graph: string[] = [];",
      "function node(op: string, a: number, b: number): number {",
      "  graph.push(op + '(' + a + ',' + b + ')');",
      "  return graph.length - 1;",
      "}",
      "function shaderHelper(): number {",
      "  const d = { x: node('helper', 1, 2) };",
      "  return d.x;",
      "}",
      "// @hylo no-transform",
      "function buildShader(): number {",
      "  const o: { a: number; b?: number } = {};",
      "  o.a = node('a', 3, 4);",
      "  o.b = shaderHelper();",
      "  for (let i = 0; i < 3; i++) { node('iter', i, i); }",
      "  return o.a + (o.b as number);",
      "}",
      "buildShader();",
      "(globalThis as Record<string, unknown>).__graph = graph.join('|');",
    ].join("\n");

    const optimized = emit(source, ALL_PASSES);
    expect(optimized).toContain("const d = { x: node('helper', 1, 2) };");
    expect(optimized).toContain("o.a = node('a', 3, 4);");
    expect(optimized).toContain("for (let i = 0; i < 3; i++)");
    expect(execGraph(optimized)).toBe("a(3,4)|helper(1,2)|iter(0,0)|iter(1,1)|iter(2,2)");
  });
});
