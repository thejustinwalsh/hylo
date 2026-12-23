import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { type DecisionRecord, shaderAotGatePass, transform } from "@hylo/core";

// The TSL ahead-of-time shader soundness gate (spec
// docs/architecture.md §2). Discovery is structural:
// the gate finds material-slot assignments (`m.colorNode = ...`, `m.positionNode = ...`,
// etc.) and proves the enclosing builder function via static binding-time analysis.
// No `// @hylo shader` directive is needed or consulted. Eligible builder → a
// "shader-aot-gate" decision with status "applied"; blocked → "skipped" with a
// blocking predicate (and the shader stays on the runtime path). The gate never transforms.

// Shared helper: returns ALL shader-aot-gate decisions from a code string.
function gateDecisions(code: string): DecisionRecord[] {
  const result = transform(
    { code, fileName: "shader.ts" },
    { createOracle: createStradaOracle, passes: [shaderAotGatePass] },
  );
  return result.decisions.filter((d) => d.optimization === "shader-aot-gate");
}

// Convenience: returns the first (and usually only) gate decision.
function gateDecision(code: string): DecisionRecord | undefined {
  return gateDecisions(code)[0];
}

describe("TSL shader AOT soundness gate — structural slot discovery", () => {
  it("marks an eligible builder (no runtime control flow, colorNode assigned) applied", () => {
    // The gate should discover the slot assignment structurally, no directive needed.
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

    const decision = gateDecision(code);
    expect(decision, "expected a shader-aot-gate decision").toBeDefined();
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.slot).toBe("colorNode");
    expect((decision?.evidence as any)?.stage).toBe("fragment");
  });

  it("if-governed slot assignment is applied (enumerable: finite branch arms are each baked)", () => {
    // A runtime param governing an if-branch produces a FINITE number of arms (two).
    // Each arm's assignment is discovered independently; both are baked and keyed by
    // getCacheKey. The assignment inside the branch is `applied` with `enumerated: true`.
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

  it("fires without a directive — a slot assignment alone triggers the gate", () => {
    // No // @hylo shader anywhere. The slot assignment is the entire signal.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      // No directive, just a plain builder
      "function buildPlain() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = color(1,1,1);",
      "  return m;",
      "}",
      "buildPlain();",
    ].join("\n");

    const decisions = gateDecisions(code);
    expect(decisions.length).toBeGreaterThan(0);
    expect(decisions[0]?.status).toBe("applied");
  });

  it("emits two decisions for a builder assigning both colorNode and positionNode", () => {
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

    const decisions = gateDecisions(code);
    expect(decisions.length).toBe(2);
    const slots = decisions.map((d) => (d.evidence as any)?.slot).sort();
    expect(slots).toEqual(["colorNode", "positionNode"]);
    const stages = decisions.map((d) => (d.evidence as any)?.stage);
    expect(stages).toContain("fragment"); // colorNode
    expect(stages).toContain("vertex"); // positionNode
    expect(decisions.every((d) => d.status === "applied")).toBe(true);
  });

  it("records materialName in evidence when the LHS object is a plain identifier", () => {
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

    const decision = gateDecision(code);
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.materialName).toBe("mat");
  });

  it("applies a module-scope slot assignment: the module is the build context (no inline frontier)", () => {
    // Top-level slot assignment: the builder IS the module. The module body has no
    // parameters, so there is no runtime-varying value reaching build-time control flow;
    // the assignment is binding-time-stable and applied. (Previously skipped as an
    // "inline frontier" — rule 1 closes that hole.)
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "const m = new MeshBasicNodeMaterial();",
      "m.colorNode = color(1,0,0);", // top-level assignment, no enclosing function
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.slot).toBe("colorNode");
  });

  it("module-scope slot governed by a runtime-bound loop still blocks (soundness held at top level)", () => {
    // A module-scope assignment governed by a for-of over a runtime array is unbounded:
    // the determinacy proof must run at module scope exactly as it does inside a builder.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "declare const colors: number[];",
      "const m = new MeshBasicNodeMaterial();",
      "for (const c of colors) { m.colorNode = color(c, 0, 0); }",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("skipped");
    expect(decision?.proof?.blockingPredicate).toBeDefined();
  });

  it("if-governed slot with outer mutable state is applied (enumerable: finite branch arms)", () => {
    // An outer mutable `let quality` governing an if-branch still produces a finite
    // number of arms. The assignment inside the branch is `applied` with `enumerated: true`.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "let quality = 0;",
      "function buildColor() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  if (quality > 1) { m.colorNode = color(1,0,0); }",
      "  return m;",
      "}",
      "buildColor();",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.enumerated).toBe(true);
  });

  it("proves each slot assignment independently: if-governed slot enumerable, sibling slot applied", () => {
    // colorNode is inside `if (mode > 0)` — the branch governs it → applied, enumerated.
    // normalNode is a sibling (not inside any runtime branch) → applied, not enumerated.
    // Both are eligible: colorNode because the branch is finite (enumerable), normalNode
    // because no branch governs it at all.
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

    // colorNode is inside a finite if-branch → applied, enumerated
    expect(colorDecision?.status).toBe("applied");
    expect((colorDecision?.evidence as any)?.enumerated).toBe(true);
    // normalNode is a sibling, not governed by any branch → applied
    expect(normalDecision?.status).toBe("applied");
  });

  it("keeps a builder eligible when a runtime param flows only into a slot value, not control flow", () => {
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function uniform(x: number): any { return {}; }",
      "function buildColor(intensity: number) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = uniform(intensity);", // runtime value routed through uniform channel: fine
      "  return m;",
      "}",
      "buildColor(0.8);",
    ].join("\n");

    expect(gateDecision(code)?.status).toBe("applied");
  });

  it("keeps a constant-bound JS loop in the builder eligible (it unrolls to fixed structure)", () => {
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function node(i: number): any { return {}; }",
      "function buildColor() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  let acc: any = null;",
      "  for (let i = 0; i < 3; i++) { acc = node(i); }",
      "  m.colorNode = acc;",
      "  return m;",
      "}",
      "buildColor();",
    ].join("\n");

    expect(gateDecision(code)?.status).toBe("applied");
  });

  it("emits no decisions when no slot assignments are present", () => {
    expect(gateDecisions("function buildNothing() { return 42; }")).toHaveLength(0);
  });

  it("discovers a slot assignment in an arrow-function builder", () => {
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function mix(a: any, b: any, c: any): any { return a; }",
      "function color(...args: any[]): any { return {}; }",
      "function uv(): any { return { x: 0 }; }",
      "const buildColor = () => {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = mix(color(0,0,1), color(1,0,0), uv().x);",
      "  return m;",
      "};",
    ].join("\n");
    const ds = gateDecisions(code);
    expect(ds).toHaveLength(1);
    expect(ds[0].status).toBe("applied");
    expect((ds[0].evidence as any).slot).toBe("colorNode");
  });

  it("switch-governed slot assignment is applied (enumerable: finite switch cases are each baked)", () => {
    // A switch with finite cases is enumerable — each case's assignment is baked and
    // keyed by getCacheKey. The runtime picks the matching variant.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildByQuality(quality: number) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  switch (quality) {",
      "    case 0: m.colorNode = color(0,0,1); break;",
      "    case 1: m.colorNode = color(0,1,0); break;",
      "    default: m.colorNode = color(1,0,0); break;",
      "  }",
      "  return m;",
      "}",
      "buildByQuality(1);",
    ].join("\n");

    const decisions = gateDecisions(code);
    expect(decisions.length).toBeGreaterThan(0);
    expect(decisions.every((d) => d.status === "applied")).toBe(true);
    expect(decisions.every((d) => (d.evidence as any)?.enumerated === true)).toBe(true);
  });

  it("for-of over a runtime array still blocks (unbounded loop, not enumerable)", () => {
    // A for-of over a runtime-varying array is unbounded: the number of distinct
    // slot values is not known at build time, so this must remain skipped.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildFromArray(colors: number[]) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  for (const c of colors) {",
      "    m.colorNode = color(c, 0, 0);",
      "  }",
      "  return m;",
      "}",
      "buildFromArray([0.5, 1.0]);",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("skipped");
    expect(decision?.proof?.blockingPredicate).toBeDefined();
  });

  it("loop gating execution-count (not value structure) is applied: the graph is invariant across iterations", () => {
    // The for-loop bound (faceMeshes.length, runtime) gates HOW MANY meshes receive the
    // assignment, but the assigned value `shader()` does not depend on the loop index or the
    // bound. Each iteration builds the SAME graph; the condition gates execution, not structure.
    // (Rule 2: condition-gates-execution-not-structure — converts the faceMeshes mixed case.)
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function shader(): any { return {}; }",
      "declare const faceMeshes: { material: MeshBasicNodeMaterial }[];",
      "function update() {",
      "  for (let i = 0; i < faceMeshes.length; i++) {",
      "    faceMeshes[i].material.colorNode = shader();",
      "  }",
      "}",
      "update();",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("applied");
  });

  it("loop whose index flows into the value structure still blocks (the condition reaches the graph)", () => {
    // Here the loop index `i` is routed into the assigned value `color(i,0,0)`, so each
    // iteration builds a DIFFERENT graph governed by an unbounded runtime count. Soundness:
    // rule 2 must NOT apply when the loop variable flows into the value's structure.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "declare const faceMeshes: { material: MeshBasicNodeMaterial }[];",
      "function update() {",
      "  for (let i = 0; i < faceMeshes.length; i++) {",
      "    faceMeshes[i].material.colorNode = color(i, 0, 0);",
      "  }",
      "}",
      "update();",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("skipped");
    expect(decision?.proof?.blockingPredicate).toBeDefined();
  });

  it("const-array element access by a runtime index is applied/enumerable (each element is a bakeable arm)", () => {
    // `nodes` is a const array literal of distinct node graphs; the runtime index selects one.
    // That is a finite enumeration: bake every element, getCacheKey selects the live arm.
    // (Rule 4, handle path: the array is a const set → enumerable.)
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildPick(idx: number) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  const nodes = [color(1,0,0), color(0,1,0), color(0,0,1)];",
      "  m.colorNode = nodes[idx];",
      "  return m;",
      "}",
      "buildPick(1);",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.enumerated).toBe(true);
  });

  it("element access into a non-enumerable (runtime-built) container is applied but NOT enumerated (getCacheKey-backstopped gap)", () => {
    // `lib` is a const binding but built imperatively, not a statically-enumerable literal. The
    // gate cannot enumerate the arms, so it does not mark `enumerated`. The decision stays
    // applied: the single captured arm is backstopped by the downstream empirical getCacheKey
    // cross-check, which falls back to the runtime path on a mismatch. This is the documented
    // true gap (rule 4), not a false-applied-wrong-arm: enumerated is false, so no multi-arm
    // bake claims to cover branches it did not.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "declare const lib: Record<string, any>;",
      "declare const sel: string;",
      "function buildDynamic() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = lib[sel];",
      "  return m;",
      "}",
      "buildDynamic();",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.enumerated).toBe(false);
  });

  it("value-expression ternary with runtime condition is applied/enumerable (finite-branch: each arm is baked independently)", () => {
    // A ternary IN the value expression is a finite-branch: two arms, each bakeable,
    // getCacheKey selects at runtime. This is the same enumerable logic as if/switch
    // governing control flow. The slot is applied with enumerated: true.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildColor(flag: boolean) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = flag ? color(1,0,0) : color(0,0,1);",
      "  return m;",
      "}",
      "buildColor(true);",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("applied");
    expect((decision?.evidence as any)?.enumerated).toBe(true);
  });

  it("runtime-governed loop in value position still blocks (unbounded: not enumerable)", () => {
    // A for-of over a runtime array in the value expression is unbounded — the number
    // of distinct shader graphs is not known at build time. This must remain skipped.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildFromArray(colors: number[]) {",
      "  const m = new MeshBasicNodeMaterial();",
      "  for (const c of colors) {",
      "    m.colorNode = color(c, 0, 0);",
      "  }",
      "  return m;",
      "}",
      "buildFromArray([0.5, 1.0]);",
    ].join("\n");

    const decision = gateDecision(code);
    expect(decision?.status).toBe("skipped");
    expect(decision?.proof?.blockingPredicate).toBeDefined();
  });
});
