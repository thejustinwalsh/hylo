import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { type DecisionRecord, shaderAotGatePass, transform } from "@hylo/core";

// Granularity tests for the per-slot-assignment binding-time proof.
//
// The gate must prove only the control flow that GOVERNS a specific slot
// assignment (if/for/while/switch ancestors that actually contain the
// assignment up to the builder), plus data-flow through the assignment's
// value expression — not the entire enclosing function body.  Sibling
// control flow that does not contain the assignment is irrelevant and must
// not block.

function gateDecisions(code: string): DecisionRecord[] {
  const result = transform(
    { code, fileName: "shader.ts" },
    { createOracle: createStradaOracle, passes: [shaderAotGatePass] },
  );
  return result.decisions.filter((d) => d.optimization === "shader-aot-gate");
}

function gateDecision(code: string): DecisionRecord | undefined {
  return gateDecisions(code)[0];
}

describe("TSL shader AOT gate — per-slot granularity (governing control flow only)", () => {
  // -------------------------------------------------------------------------
  // 1. Sibling capability guard does NOT block a static slot assignment
  // -------------------------------------------------------------------------
  it("sibling guard (WebGPU.isAvailable) does not block a static colorNode assignment", () => {
    // The if-throw is a sibling of the slot assignment, not an ancestor.
    // Today this wrongly returns 'skipped'; after the fix it must be 'applied'.
    const code = [
      "declare const WebGPU: { isAvailable(): boolean };",
      "declare const storageTexture: any;",
      "declare function texture(t: any): any;",
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function init() {",
      "  if (WebGPU.isAvailable() === false) { throw new Error('WebGPU not available'); }",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = texture(storageTexture);",
      "  return m;",
      "}",
      "init();",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision, "expected a shader-aot-gate decision").toBeDefined();
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.slot).toBe("colorNode");
  });

  // -------------------------------------------------------------------------
  // 2. Sibling loop with Math.random does NOT block a static slot assignment
  // -------------------------------------------------------------------------
  it("sibling object-spawn loop with Math.random does not block a static slot assignment", () => {
    const code = [
      "declare function texture(t: any): any;",
      "declare const myTex: any;",
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function init() {",
      "  const objects: any[] = [];",
      "  for (let i = 0; i < 100; i++) {",
      "    objects.push({ x: Math.random(), y: Math.random() });",
      "  }",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = texture(myTex);",
      "  return m;",
      "}",
      "init();",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision, "expected a shader-aot-gate decision").toBeDefined();
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.slot).toBe("colorNode");
  });

  // -------------------------------------------------------------------------
  // 3. A branch that GOVERNS the assignment is now enumerable → applied
  // -------------------------------------------------------------------------
  it("a runtime-value if/else that governs both arms is applied (enumerable: both arms baked)", () => {
    // Each arm is a separate slot assignment discovered independently.
    // The runtime picks the live arm by getCacheKey; both were baked → sound.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function build(value: boolean) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  if (value) {",
      "    m.colorNode = color(1, 0, 0);",
      "  } else {",
      "    m.colorNode = color(0, 0, 1);",
      "  }",
      "  return m;",
      "}",
      "build(true);",
    ].join("\n");

    // Both slot assignments are in finite if/else arms → both applied, enumerated.
    const decisions = gateDecisions(code);
    expect(decisions.length).toBeGreaterThan(0);
    expect(decisions.every((d) => d.status === "applied")).toBe(true);
    expect(decisions.every((d) => (d.evidence as any)?.enumerated === true)).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 4. The original single-arm fixture (`if (mode > 0)`) is now enumerable
  // -------------------------------------------------------------------------
  it("the original single-arm if (mode > 0) colorNode is now applied (enumerable)", () => {
    // A single-arm if is still finite (one arm). The arm's assignment is baked;
    // when the condition is false at runtime, there is no colorNode assignment to
    // pick — getCacheKey misses to the runtime fallback, which is correct.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildColor(mode: number) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  if (mode > 0) { m.colorNode = color(1,0,0); }",
      "  return m;",
      "}",
      "buildColor(1);",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.enumerated).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 5. Mixed builder: if-governed slot enumerable, ungoverned slot applied
  // -------------------------------------------------------------------------
  it("mixed builder: if-governed slot is applied (enumerable), ungoverned slot is applied", () => {
    // colorNode is inside `if (mode > 0)` → applied, enumerated (finite branch)
    // normalNode is a sibling (not governed) → applied, not enumerated
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; normalNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function normal(...args: any[]): any { return {}; }",
      "function buildDouble(mode: number) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  if (mode > 0) { m.colorNode = color(1,0,0); }",
      "  m.normalNode = normal(0,1,0);",
      "  return m;",
      "}",
      "buildDouble(1);",
    ].join("\n");

    const decisions = gateDecisions(code);
    expect(decisions.length).toBe(2);

    const colorDecision = decisions.find((d) => (d.evidence as any)?.slot === "colorNode");
    const normalDecision = decisions.find((d) => (d.evidence as any)?.slot === "normalNode");

    // colorNode in finite if-branch → applied, enumerated
    expect(colorDecision?.status).toBe("applied");
    expect((colorDecision?.evidence as any)?.enumerated).toBe(true);
    // normalNode not governed by any branch → applied
    expect(normalDecision?.status).toBe("applied");
  });

  // -------------------------------------------------------------------------
  // 6. Governing while-loop condition blocks the assignment inside the body
  // -------------------------------------------------------------------------
  it("assignment inside a while loop governed by a runtime param is blocked", () => {
    // Use count directly in the while condition (no separate induction variable)
    // so the blocking predicate is unambiguously the runtime param.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "declare function shouldContinue(n: number): boolean;",
      "function buildWhile(count: number) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  while (count > 0) {",
      "    m.colorNode = color(1,0,0);",
      "  }",
      "  return m;",
      "}",
      "buildWhile(3);",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("skipped");
    expect(decision?.proof?.blockingPredicate).toMatch(/count/);
  });

  // -------------------------------------------------------------------------
  // 7. GUI callback sibling does not pollute the outer builder's slot
  // -------------------------------------------------------------------------
  it("a GUI callback sibling containing runtime logic does not block an outer static slot", () => {
    const code = [
      "declare const gui: { onChange(cb: (v: number) => void): void };",
      "declare function texture(t: any): any;",
      "declare const myTex: any;",
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function init() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = texture(myTex);",
      "  gui.onChange((val: number) => {",
      "    if (val > 0.5) { (m as any).opacity = val; }",
      "  });",
      "  return m;",
      "}",
      "init();",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision, "expected a shader-aot-gate decision").toBeDefined();
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.slot).toBe("colorNode");
  });
});
