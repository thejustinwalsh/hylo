// M7 — headless TSL node-graph capture. The open end-to-end seam: walk a live three.js
// material's node graph (built in bun, no renderer needed — graph-build is pure JS) and
// turn it into the data the AOT lane consumes — the graph cache key (the primary runtime
// bind key), the value operations that must be covered to emit it, and the engine inputs.
//
// This is deliberately decoupled from three.js: it takes an already-built root node and
// reads the public node API (`type`, `getCacheKey`, `traverse`, and per-class
// discriminators). The caller imports three and builds the graph; this stays pure and
// unit-testable. Source-string capture (for the source-hash fallback key) needs a real
// renderer and is the separate Route 1 path; the graphKey captured here is the primary
// bind key (roadmap item 2), so the primary lane is fully headless.

import type { ShaderStage } from "../runtime/manifest.ts";

/** The minimal slice of the three.js Node API the capture reads. */
export interface NodeLike {
  readonly type: string;
  getCacheKey(force?: boolean): unknown;
  traverse(cb: (n: NodeLike) => void): void;
  readonly method?: string; // MathNode: mix/sin/…
  readonly op?: string; // OperatorNode: + - * / < …
  readonly nodeType?: string | null; // ConstNode/JoinNode/AttributeNode: color/vec4/vec2…
}

export type NodeKind = "op" | "operator" | "constructor" | "const" | "accessor" | "input" | "structural" | "unknown";

export interface ResolvedNode {
  readonly type: string;
  readonly kind: NodeKind;
  /** The coverage-matrix name (op/operator/constructor) or input/const descriptor. */
  readonly name?: string;
}

export interface CapturedShader {
  /** Node.getCacheKey() — the primary runtime bind key (graphKey). */
  readonly graphKey: string;
  readonly stage: ShaderStage;
  readonly nodes: readonly ResolvedNode[];
  /** Distinct value operations (op/operator/constructor) that must be coverage-verified. */
  readonly ops: readonly string[];
  /** Distinct engine inputs (attributes/uniforms) — bound by the runtime, not emitted. */
  readonly inputs: readonly string[];
}

// three.js OperatorNode carries the operator as a symbol; map to the coverage-matrix name.
const OP_SYMBOL_TO_NAME: Record<string, string> = {
  "+": "add", "-": "sub", "*": "mul", "/": "div", "%": "mod",
  "<": "lessThan", "<=": "lessThanEqual", ">": "greaterThan", ">=": "greaterThanEqual",
  "==": "equal", "!=": "notEqual", "&&": "and", "||": "or",
  "&": "bitAnd", "|": "bitOr", "^": "bitXor", "<<": "shiftLeft", ">>": "shiftRight",
};

/** Classify one node by its three.js class + discriminator into a coverage-relevant kind. */
export function resolveNode(n: NodeLike): ResolvedNode {
  const type = n.type;
  switch (type) {
    case "MathNode": return { type, kind: "op", name: n.method };
    case "OperatorNode": return { type, kind: "operator", name: n.op ? (OP_SYMBOL_TO_NAME[n.op] ?? n.op) : undefined };
    case "ConstNode": return { type, kind: "const", name: n.nodeType ?? undefined };
    case "JoinNode": return { type, kind: "constructor", name: n.nodeType ?? undefined };
    case "ConvertNode": return { type, kind: "constructor", name: n.nodeType ?? undefined };
    case "SplitNode": return { type, kind: "accessor", name: "swizzle" };
    case "AttributeNode": return { type, kind: "input", name: n.nodeType ?? "attribute" };
    case "UniformNode": return { type, kind: "input", name: "uniform" };
    // Structural composition the emitter handles directly, not nodes to verify.
    case "VarNode":
    case "ContextNode":
    case "StackNode":
    case "AssignNode":
      return { type, kind: "structural" };
    default:
      return { type, kind: "unknown", name: type };
  }
}

/** Walk a built TSL graph into a CapturedShader. */
export function captureGraph(root: NodeLike, stage: ShaderStage): CapturedShader {
  const nodes: ResolvedNode[] = [];
  root.traverse((n) => nodes.push(resolveNode(n)));
  const ops = [
    ...new Set(
      nodes
        .filter((n) => n.kind === "op" || n.kind === "operator" || n.kind === "constructor")
        .map((n) => n.name)
        .filter((x): x is string => !!x),
    ),
  ];
  const inputs = [...new Set(nodes.filter((n) => n.kind === "input").map((n) => n.name).filter((x): x is string => !!x))];
  return { graphKey: String(root.getCacheKey(true)), stage, nodes, ops, inputs };
}

/** A three.js material's graph(s): colorNode → fragment (extend with position/vertex later). */
export interface MaterialLike {
  readonly colorNode?: NodeLike;
  readonly positionNode?: NodeLike;
}

export function captureMaterial(material: MaterialLike): CapturedShader[] {
  const out: CapturedShader[] = [];
  if (material.colorNode) out.push(captureGraph(material.colorNode, "fragment"));
  if (material.positionNode) out.push(captureGraph(material.positionNode, "vertex"));
  return out;
}

export interface CoverageVerdict {
  /** True iff every value op is coverage-verified and no node is an unknown type. */
  readonly emittable: boolean;
  readonly covered: readonly string[];
  readonly uncovered: readonly string[];
  readonly unknownTypes: readonly string[];
}

/**
 * Decide whether a captured graph can be AOT-emitted: every value operation must be
 * coverage-verified, and no node may be of an unknown class. Constants, structural
 * composition, swizzle accessors, and engine inputs do not block (the emitter composes
 * them / the runtime binds them) — only unverified value ops and unknown nodes do. A
 * non-emittable graph keeps the runtime path (invariant 1, additive).
 */
export function coverageVerdict(captured: CapturedShader, verified: ReadonlySet<string>): CoverageVerdict {
  const covered: string[] = [];
  const uncovered: string[] = [];
  for (const op of captured.ops) (verified.has(op) ? covered : uncovered).push(op);
  const unknownTypes = [...new Set(captured.nodes.filter((n) => n.kind === "unknown").map((n) => n.type))];
  return { emittable: uncovered.length === 0 && unknownTypes.length === 0, covered, uncovered, unknownTypes };
}
