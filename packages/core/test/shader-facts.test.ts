import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { shaderAotGatePass, transform } from "@hylo/core";
import type { ShaderFactExport } from "@hylo/core";

// Drives transform() with the shader-aot-gate pass and returns the shaderFacts export.
function shaderFacts(code: string): ShaderFactExport {
  const result = transform(
    { code, fileName: "shader.ts" },
    { createOracle: createStradaOracle, passes: [shaderAotGatePass] },
  );
  return result.shaderFacts;
}

describe("shaderFacts fact export — curated shader-aot-gate projection", () => {
  it("carries the correct schema version", () => {
    const facts = shaderFacts("function buildNothing() { return 42; }");
    expect(facts.schemaVersion).toBe("hylo.shader-facts.v1");
  });

  it("returns empty candidates and zero totals when no slot assignments are present", () => {
    const facts = shaderFacts("function buildNothing() { return 42; }");
    expect(facts.candidates).toHaveLength(0);
    expect(facts.totals.candidates).toBe(0);
    expect(facts.totals.applied).toBe(0);
    expect(facts.totals.skipped).toBe(0);
  });

  it("records an applied candidate with correct slot, stage, and builder", () => {
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function mix(a: any, b: any, c: any): any { return a; }",
      "function color(...args: any[]): any { return {}; }",
      "function uv(): any { return { x: 0 }; }",
      "function buildColor() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = mix(color(0,0,1), color(1,0,0), uv().x);",
      "  return m;",
      "}",
      "buildColor();",
    ].join("\n");

    const facts = shaderFacts(code);
    expect(facts.candidates.length).toBeGreaterThanOrEqual(1);
    expect(facts.totals.applied).toBeGreaterThanOrEqual(1);

    const applied = facts.candidates.find((c) => c.status === "applied");
    expect(applied).toBeDefined();
    expect(applied?.slot).toBe("colorNode");
    expect(applied?.stage).toBe("fragment");
    expect(applied?.builder).toBe("buildColor");
  });

  it("carries the gate's proven determinate closure on an applied candidate", () => {
    // The applied slot's value (mix(color(...), color(...), uv().x)) depends on the helper
    // declarations the gate proved determinate. The fact must carry that closure verbatim so
    // the bake slices from the gate's proof, not from a re-walked AST. ClosureDecl entries are
    // serializable ({ file, pos, end, text }).
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function mix(a: any, b: any, c: any): any { return a; }",
      "function color(...args: any[]): any { return {}; }",
      "function uv(): any { return { x: 0 }; }",
      "function buildColor() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = mix(color(0,0,1), color(1,0,0), uv().x);",
      "  return m;",
      "}",
      "buildColor();",
    ].join("\n");

    const facts = shaderFacts(code);
    const applied = facts.candidates.find((c) => c.status === "applied");
    expect(applied).toBeDefined();
    expect(Array.isArray(applied?.closure)).toBe(true);
    expect(applied!.closure!.length).toBeGreaterThan(0);
    // Each entry is the JSON-safe ClosureDecl the U2 slicer consumes.
    for (const decl of applied!.closure!) {
      expect(typeof decl.file).toBe("string");
      expect(typeof decl.pos).toBe("number");
      expect(typeof decl.end).toBe("number");
      expect(typeof decl.text).toBe("string");
    }
    // The closure is the slot value's determinate dependency set: the helpers the assignment RHS
    // (mix(color(...), color(...), uv().x)) transitively uses, captured verbatim.
    expect(applied!.closure!.some((d) => d.text.includes("function mix"))).toBe(true);
    expect(applied!.closure!.some((d) => d.text.includes("function color"))).toBe(true);
    expect(applied!.closure!.some((d) => d.text.includes("function uv"))).toBe(true);
  });

  it("omits closure on a skipped candidate (no proven slice to carry)", () => {
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildColor(colors: number[]) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  for (const c of colors) {",
      "    m.colorNode = color(c, 0, 0);",
      "  }",
      "  return m;",
      "}",
      "buildColor([1, 0, 0]);",
    ].join("\n");

    const facts = shaderFacts(code);
    const skipped = facts.candidates.find((c) => c.status === "skipped");
    expect(skipped).toBeDefined();
    expect(skipped?.closure).toBeUndefined();
  });

  it("records a skipped candidate with a blocking reason", () => {
    // A runtime-governed loop is unbounded and blocks (not enumerable).
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildColor(colors: number[]) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  for (const c of colors) {",
      "    m.colorNode = color(c, 0, 0);",
      "  }",
      "  return m;",
      "}",
      "buildColor([1, 0, 0]);",
    ].join("\n");

    const facts = shaderFacts(code);
    expect(facts.totals.skipped).toBeGreaterThanOrEqual(1);

    const skipped = facts.candidates.find((c) => c.status === "skipped");
    expect(skipped).toBeDefined();
    expect(skipped?.reason).toBeTruthy();
  });

  it("records both applied and skipped candidates when an eligible and a blocked builder coexist", () => {
    // Two builders: one clean (applied), one with a runtime-governed loop (blocked —
    // unbounded loop over a runtime array is not enumerable).
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildClean() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = color(1,0,0);",
      "  return m;",
      "}",
      "function buildBlocked(colors: number[]) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  for (const c of colors) {",
      "    m.colorNode = color(c, 0, 0);",
      "  }",
      "  return m;",
      "}",
      "buildClean();",
      "buildBlocked([1, 0, 0]);",
    ].join("\n");

    const facts = shaderFacts(code);
    expect(facts.totals.candidates).toBe(2);
    expect(facts.totals.applied).toBe(1);
    expect(facts.totals.skipped).toBeGreaterThanOrEqual(1);

    const applied = facts.candidates.find((c) => c.status === "applied");
    expect(applied?.slot).toBe("colorNode");
    expect(applied?.stage).toBe("fragment");
    expect(applied?.builder).toBeTruthy();
  });

  it("records materialName when the LHS object is a plain identifier", () => {
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildMat() {",
      "  const mat = new MeshBasicNodeMaterial();",
      "  mat.colorNode = color(0,0,0);",
      "  return mat;",
      "}",
      "buildMat();",
    ].join("\n");

    const facts = shaderFacts(code);
    const applied = facts.candidates.find((c) => c.status === "applied");
    expect(applied?.materialName).toBe("mat");
  });

  it("records proofStages as an array on a skipped decision", () => {
    // A genuine block — a runtime-conditioned for-of loop builds an unbounded number of distinct
    // graphs — is skipped. (A bare top-level assignment is no longer a skip: rule 1 applies the
    // module as the build context.) The projected fact must still carry proofStages as an array.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "declare const colors: number[];",
      "const m = new MeshBasicNodeMaterial();",
      "for (const c of colors) { m.colorNode = color(c, 0, 0); }",
    ].join("\n");

    const facts = shaderFacts(code);
    expect(facts.totals.skipped).toBeGreaterThanOrEqual(1);
    const skipped = facts.candidates.find((c) => c.status === "skipped");
    // proofStages may be empty or populated; either way it must be an array
    expect(Array.isArray(skipped?.proofStages)).toBe(true);
  });

  it("totals.candidates equals candidates.length", () => {
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; positionNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function position(...args: any[]): any { return {}; }",
      "function buildMulti() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = color(1,0,0);",
      "  m.positionNode = position(0,1,0);",
      "  return m;",
      "}",
      "buildMulti();",
    ].join("\n");

    const facts = shaderFacts(code);
    expect(facts.totals.candidates).toBe(facts.candidates.length);
    expect(facts.totals.applied + facts.totals.skipped).toBe(facts.candidates.length);
  });
});
