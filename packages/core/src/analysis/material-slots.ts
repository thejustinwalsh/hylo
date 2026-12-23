import * as ts from "typescript";

// @hylo/core is host-agnostic; the stage type is defined locally (do not import from native/shader).
export type ShaderStage = "vertex" | "fragment";

/**
 * The three.js NodeMaterial shader-node slots we recognize, each mapped to the stage its code
 * lands in. Slot names are a closed, known set on NodeMaterial / MeshStandardNodeMaterial
 * (three/src/materials/nodes). positionNode/vertexNode feed the vertex stage; the rest feed
 * the fragment stage. Slots we don't list (shadow/MRT exotica) simply aren't discovered yet —
 * those materials stay on the runtime path, which is sound.
 */
export const MATERIAL_SHADER_SLOTS: ReadonlyMap<string, ShaderStage> = new Map<string, ShaderStage>(
  [
    ["positionNode", "vertex"],
    ["vertexNode", "vertex"],
    ["colorNode", "fragment"],
    ["normalNode", "fragment"],
    ["emissiveNode", "fragment"],
    ["opacityNode", "fragment"],
    ["roughnessNode", "fragment"],
    ["metalnessNode", "fragment"],
    ["aoNode", "fragment"],
    ["outputNode", "fragment"],
    ["fragmentNode", "fragment"],
    ["depthNode", "fragment"],
  ],
);

/** One discovered `<obj>.<slot> = <expr>` site. */
export interface SlotAssignment {
  readonly slot: string;
  readonly stage: ShaderStage;
  readonly node: ts.BinaryExpression; // the assignment expression
  readonly materialName: string | undefined; // the LHS object identifier, when it is a plain identifier
}

/**
 * Find every `<obj>.<slot> = <expr>` in the source where `<slot>` is a recognized material
 * shader slot. AST-only: structural recognition is sufficient (these slot names are unique to
 * TSL material code, and the runtime getCacheKey bind makes a false positive a harmless miss).
 */
export function findSlotAssignments(sourceFile: ts.SourceFile): SlotAssignment[] {
  const out: SlotAssignment[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left)
    ) {
      const slot = node.left.name.text;
      const stage = MATERIAL_SHADER_SLOTS.get(slot);
      if (stage) {
        const obj = node.left.expression;
        out.push({ slot, stage, node, materialName: ts.isIdentifier(obj) ? obj.text : undefined });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return out;
}
