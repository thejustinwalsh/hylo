import { describe, it, expect } from "vitest";
import {
  projectShaderWorklist,
  type ShaderFactExport,
  type ShaderCandidateFact,
} from "../src/shader-facts.ts";
import { SHADER_FACTS_SCHEMA_VERSION } from "../src/shader-facts.ts";

// Helper: build a minimal applied ShaderCandidateFact.
function applied(
  module: string,
  builder: string,
  materialName: string | undefined,
  slot: string,
  stage: string,
  closure?: ShaderCandidateFact["closure"],
): ShaderCandidateFact {
  return {
    status: "applied",
    module,
    builder,
    line: 1,
    slot,
    stage,
    materialName,
    reason: "shader-aot-gate applied",
    proofStages: [],
    ...(closure !== undefined ? { closure } : {}),
  };
}

// Helper: build a minimal skipped ShaderCandidateFact.
function skipped(
  module: string,
  builder: string,
  materialName: string | undefined,
  slot: string,
  stage: string,
  reason = "blocked",
): ShaderCandidateFact {
  return {
    status: "skipped",
    module,
    builder,
    line: 2,
    slot,
    stage,
    materialName,
    reason,
    proofStages: [],
  };
}

function makeExport(candidates: ShaderCandidateFact[]): ShaderFactExport {
  return {
    schemaVersion: SHADER_FACTS_SCHEMA_VERSION,
    totals: {
      candidates: candidates.length,
      applied: candidates.filter((c) => c.status === "applied").length,
      skipped: candidates.filter((c) => c.status === "skipped").length,
    },
    candidates,
  };
}

describe("projectShaderWorklist", () => {
  it("groups two applied facts on the same module+builder+materialName into one material with two slots", () => {
    const facts = makeExport([
      applied("src/scene.ts", "buildScene", "mat", "colorNode", "fragment"),
      applied("src/scene.ts", "buildScene", "mat", "positionNode", "vertex"),
    ]);
    const worklist = projectShaderWorklist(facts);

    expect(worklist.materials).toHaveLength(1);
    expect(worklist.frontier).toHaveLength(0);

    const mat = worklist.materials[0];
    expect(mat.module).toBe("src/scene.ts");
    expect(mat.builder).toBe("buildScene");
    expect(mat.materialName).toBe("mat");

    // Insertion order preserved.
    expect(mat.slots).toHaveLength(2);
    expect(mat.slots[0]).toEqual({ slot: "colorNode", stage: "fragment" });
    expect(mat.slots[1]).toEqual({ slot: "positionNode", stage: "vertex" });
  });

  it("produces two materials when materialName differs within the same builder", () => {
    const facts = makeExport([
      applied("src/scene.ts", "buildScene", "matA", "colorNode", "fragment"),
      applied("src/scene.ts", "buildScene", "matB", "colorNode", "fragment"),
    ]);
    const worklist = projectShaderWorklist(facts);

    expect(worklist.materials).toHaveLength(2);
    expect(worklist.materials[0].materialName).toBe("matA");
    expect(worklist.materials[1].materialName).toBe("matB");
  });

  it("puts skipped facts in frontier, not in materials", () => {
    const skipFact = skipped("src/other.ts", "buildOther", undefined, "colorNode", "fragment");
    const facts = makeExport([
      applied("src/scene.ts", "buildScene", "mat", "colorNode", "fragment"),
      skipFact,
    ]);
    const worklist = projectShaderWorklist(facts);

    expect(worklist.materials).toHaveLength(1);
    expect(worklist.frontier).toHaveLength(1);
    expect(worklist.frontier[0]).toBe(skipFact); // same reference, not cloned
  });

  it("returns empty materials and empty frontier for an empty fact export", () => {
    const worklist = projectShaderWorklist(makeExport([]));
    expect(worklist.materials).toHaveLength(0);
    expect(worklist.frontier).toHaveLength(0);
  });

  it("handles undefined materialName as a stable grouping key (two undefined facts → one material)", () => {
    const facts = makeExport([
      applied("src/a.ts", "buildA", undefined, "slot1", "vertex"),
      applied("src/a.ts", "buildA", undefined, "slot2", "fragment"),
    ]);
    const worklist = projectShaderWorklist(facts);

    expect(worklist.materials).toHaveLength(1);
    expect(worklist.materials[0].materialName).toBeUndefined();
    expect(worklist.materials[0].slots).toHaveLength(2);
  });

  it("preserves insertion order across multiple distinct materials", () => {
    const facts = makeExport([
      applied("src/a.ts", "buildA", "first", "colorNode", "fragment"),
      applied("src/b.ts", "buildB", "second", "colorNode", "fragment"),
      applied("src/a.ts", "buildA", "first", "positionNode", "vertex"),
    ]);
    const worklist = projectShaderWorklist(facts);

    expect(worklist.materials).toHaveLength(2);
    expect(worklist.materials[0].materialName).toBe("first");
    expect(worklist.materials[0].slots).toHaveLength(2);
    expect(worklist.materials[1].materialName).toBe("second");
  });

  it("carries the gate's closure onto the discovered material (material-wide, from the applied slot)", () => {
    const closure = [
      { file: "src/scene.ts", pos: 0, end: 40, text: "function buildScene() { return {}; }" },
    ];
    const facts = makeExport([
      applied("src/scene.ts", "buildScene", "mat", "colorNode", "fragment", closure),
    ]);
    const worklist = projectShaderWorklist(facts);

    expect(worklist.materials).toHaveLength(1);
    expect(worklist.materials[0].closure).toEqual(closure);
  });

  it("picks the first applied slot's closure when slots of one material carry different closures", () => {
    const c1 = [{ file: "src/scene.ts", pos: 0, end: 10, text: "first" }];
    const c2 = [{ file: "src/scene.ts", pos: 20, end: 30, text: "second" }];
    const facts = makeExport([
      applied("src/scene.ts", "buildScene", "mat", "colorNode", "fragment", c1),
      applied("src/scene.ts", "buildScene", "mat", "positionNode", "vertex", c2),
    ]);
    const worklist = projectShaderWorklist(facts);

    expect(worklist.materials).toHaveLength(1);
    expect(worklist.materials[0].closure).toEqual(c1);
  });

  it("leaves closure undefined on a material whose applied slots carry no closure", () => {
    const facts = makeExport([
      applied("src/scene.ts", "buildScene", "mat", "colorNode", "fragment"),
    ]);
    const worklist = projectShaderWorklist(facts);

    expect(worklist.materials).toHaveLength(1);
    expect(worklist.materials[0].closure).toBeUndefined();
  });

  it("all skipped facts appear in frontier in original order", () => {
    const s1 = skipped("src/a.ts", "buildA", undefined, "s1", "fragment", "inline-frontier");
    const s2 = skipped("src/b.ts", "buildB", undefined, "s2", "vertex", "blocked");
    const worklist = projectShaderWorklist(makeExport([s1, s2]));

    expect(worklist.materials).toHaveLength(0);
    expect(worklist.frontier).toHaveLength(2);
    expect(worklist.frontier[0]).toBe(s1);
    expect(worklist.frontier[1]).toBe(s2);
  });
});
