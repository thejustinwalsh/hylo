import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { findSlotAssignments, MATERIAL_SHADER_SLOTS } from "../src/analysis/material-slots.ts";

function sf(src: string): ts.SourceFile {
  return ts.createSourceFile("scene.ts", src, ts.ScriptTarget.ESNext, true);
}

describe("findSlotAssignments", () => {
  it("recognizes colorNode (fragment) and positionNode (vertex) slot assignments", () => {
    const src = `
      const m = new MeshBasicNodeMaterial();
      m.colorNode = mix(color(0,0,1), color(1,0,0), uv().x);
      m.positionNode = wave(uv());
      m.depthWrite = false;   // NOT a shader slot
    `;
    const found = findSlotAssignments(sf(src));
    const byslot = Object.fromEntries(found.map((a) => [a.slot, a.stage]));
    expect(byslot).toEqual({ colorNode: "fragment", positionNode: "vertex" });
    // depthWrite is not a recognized slot
    expect(found.some((a) => a.slot === "depthWrite")).toBe(false);
    // materialName is captured for the simple `m.<slot>` form
    expect(found.every((a) => a.materialName === "m")).toBe(true);
  });

  it("the slot map covers the core renderable slots with correct stages", () => {
    expect(MATERIAL_SHADER_SLOTS.get("colorNode")).toBe("fragment");
    expect(MATERIAL_SHADER_SLOTS.get("vertexNode")).toBe("vertex");
    expect(MATERIAL_SHADER_SLOTS.get("positionNode")).toBe("vertex");
    expect(MATERIAL_SHADER_SLOTS.has("depthWrite")).toBe(false);
  });
});
