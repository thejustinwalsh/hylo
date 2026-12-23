import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { type DecisionRecord, shaderAotGatePass, transform } from "@hylo/core";

// The determinate-closure contract (spec §contract, U1 emits / U2 consumes).
//
// On every APPLIED slot decision, `evidence.closure` is the determinate slice the gate proved:
// the set of project-source declarations the slot's value transitively depends on, each entry a
// serializable { file, pos, end, text }. The slicer (U2) emits its isolated module from exactly
// this set instead of re-walking the AST, so the slice IS the gate's proven closure. These tests
// pin the closure's presence and correctness; they are the contract U2 develops against.

function gateDecisions(code: string): DecisionRecord[] {
  const result = transform(
    { code, fileName: "shader.ts" },
    { createOracle: createStradaOracle, passes: [shaderAotGatePass] },
  );
  return result.decisions.filter((d) => d.optimization === "shader-aot-gate");
}

interface ClosureDecl {
  file: string;
  pos: number;
  end: number;
  text: string;
}

function closureOf(d: DecisionRecord | undefined): ClosureDecl[] {
  return ((d?.evidence as any)?.closure ?? []) as ClosureDecl[];
}

describe("shader AOT gate — evidence.closure (the U2 slicer contract)", () => {
  it("attaches a closure on an applied decision, with the well-formed { file, pos, end, text } shape", () => {
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "const tint = color(1, 0, 0);",
      "function build() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = tint;",
      "  return m;",
      "}",
      "build();",
    ].join("\n");

    const d = gateDecisions(code).find((x) => (x.evidence as any)?.slot === "colorNode");
    expect(d?.status).toBe("applied");
    const closure = closureOf(d);
    expect(closure.length).toBeGreaterThan(0);
    for (const e of closure) {
      expect(typeof e.file).toBe("string");
      expect(typeof e.pos).toBe("number");
      expect(typeof e.end).toBe("number");
      expect(e.end).toBeGreaterThan(e.pos);
      expect(typeof e.text).toBe("string");
      // The captured text must equal the source span it points at (serializable + faithful).
      expect(e.text.length).toBe(e.end - e.pos);
    }
  });

  it("collects the value's transitive determinate dependencies (the const it reads, and that const's deps)", () => {
    // m.colorNode = tint; tint = mixThem(a, b); a, b are consts. The closure must contain the
    // full transitive determinate slice: tint, mixThem, a, b — everything needed to rebuild the
    // value standalone.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function mixThem(x: any, y: any): any { return x; }",
      "const a = color(1, 0, 0);",
      "const b = color(0, 0, 1);",
      "const tint = mixThem(a, b);",
      "function build() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = tint;",
      "  return m;",
      "}",
      "build();",
    ].join("\n");

    const d = gateDecisions(code).find((x) => (x.evidence as any)?.slot === "colorNode");
    const texts = closureOf(d)
      .map((e) => e.text)
      .join("\n");
    expect(texts).toMatch(/const tint = mixThem\(a, b\);/);
    expect(texts).toMatch(/function mixThem/);
    expect(texts).toMatch(/const a = color\(1, 0, 0\);/);
    expect(texts).toMatch(/const b = color\(0, 0, 1\);/);
  });

  it("does not pull library / ambient declarations into the closure (the trust boundary)", () => {
    // `uniform` is ambient (declare); the runtime channel covers it. It must not appear in the
    // determinate slice — the closure is project-source determinate declarations only.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "declare function uniform(x: number): any;",
      "const base = 0.5;",
      "function build() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  m.colorNode = uniform(base);",
      "  return m;",
      "}",
      "build();",
    ].join("\n");

    const d = gateDecisions(code).find((x) => (x.evidence as any)?.slot === "colorNode");
    expect(d?.status).toBe("applied");
    const texts = closureOf(d)
      .map((e) => e.text)
      .join("\n");
    // The const `base` is project source → included.
    expect(texts).toMatch(/const base = 0\.5;/);
    // `uniform` is an ambient declare → excluded.
    expect(texts).not.toMatch(/declare function uniform/);
  });

  it("emits a closure for a module-scope (rule 1) applied slot too", () => {
    // Rule 1 made module-scope assignments applied; they must carry a closure like any other.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "const swatch = color(0, 1, 0);",
      "const m = new MeshBasicNodeMaterial();",
      "m.colorNode = swatch;",
    ].join("\n");

    const d = gateDecisions(code).find((x) => (x.evidence as any)?.slot === "colorNode");
    expect(d?.status).toBe("applied");
    const texts = closureOf(d)
      .map((e) => e.text)
      .join("\n");
    expect(texts).toMatch(/const swatch = color\(0, 1, 0\);/);
  });

  it("is slicer-complete: it includes the builder's own declaration and the module-scope decls its body needs, not just the slot value", () => {
    // The slicer (U2) emits an isolated module from the closure and must EXPORT the builder; the
    // closure therefore has to carry the builder declaration itself plus the module-scope decls the
    // builder body references, not merely the slot value's dependencies. A builder-LOCAL decl stays
    // inside the builder's own captured text and must NOT be duplicated as a standalone statement.
    const code = [
      "class MeshBasicNodeMaterial { colorNode: any; }",
      "function color(...args: any[]): any { return {}; }",
      "function buildMat() {",
      "  const m = new MeshBasicNodeMaterial();",
      "  const localTint = color(1, 1, 1);",
      "  m.colorNode = localTint;",
      "  return m;",
      "}",
      "buildMat();",
    ].join("\n");

    const d = gateDecisions(code).find((x) => (x.evidence as any)?.slot === "colorNode");
    expect(d?.status).toBe("applied");
    const texts = closureOf(d).map((e) => e.text);
    const joined = texts.join("\n");
    // The builder's own declaration is in the closure, so the slicer can emit and export it.
    expect(joined).toMatch(/function buildMat\(/);
    // The module-scope helper the builder body calls is captured.
    expect(joined).toMatch(/function color\(/);
    // The builder-local const is inside the builder's text, never emitted standalone (no duplicate).
    const standaloneLocal = texts.filter((t) => /^const localTint =/.test(t.trim()));
    expect(standaloneLocal).toHaveLength(0);
  });
});
