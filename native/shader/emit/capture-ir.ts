// M12 — capture a TSL graph's full DAG into a compact IR the composer can walk. Where the
// M7 capture (capture/capture-graph.ts) only collected node TYPES + the graph key (enough
// to decide emittability), this captures the whole structure: every node, its ORDERED
// operands (the edges), and the per-type attributes (math method, operator symbol, swizzle
// components, constructor/const nodeType, constant value) the lowering needs to emit it.
//
// three.js node operand model (probed): node.getChildren() yields the ordered operand nodes
// for structural composition (JoinNode components, MathNode a/b/c, SplitNode source, …); the
// node-specific role is read from typed fields (method, op, components, nodeType, value).
//
// Pure — it reads a minimal RawNode shape, so the caller owns the three.js import. The
// materialization pre-pass for lazy shader-function accessors (positionWorld, normalView…)
// composes on top of this (see materialize.ts) by expanding ShaderCall wrappers before capture.

/** A scalar or vector constant, normalized from three.js Color/Vector/number. */
export type ConstValue = number | readonly number[];

export interface IrNode {
  readonly id: number;
  readonly type: string; // three.js class, e.g. MathNode / JoinNode / ConstNode
  readonly operands: readonly number[]; // child node ids, in operand order
  readonly method?: string; // MathNode: mix/sin/…
  readonly op?: string; // OperatorNode: + - * / …
  readonly components?: string; // SplitNode swizzle: "x" / "xyz" / "rgb"
  readonly nodeType?: string; // JoinNode/ConvertNode/ConstNode/AttributeNode: vec4/color/float/…
  readonly value?: ConstValue; // ConstNode literal
  readonly source?: string; // ColorSpaceNode: source color space (e.g. "srgb", "srgb-linear", "WorkingColorSpace")
  readonly target?: string; // ColorSpaceNode: target color space
  readonly scope?: string; // IndexNode: "vertex", "instance" or "draw"
  readonly conversionType?: string; // BitcastNode: the type the bits are read as
  readonly inputType?: string; // BitcastNode: the type the bits come from
}

export interface IrGraph {
  readonly rootId: number;
  readonly nodes: ReadonlyMap<number, IrNode>;
}

/** The minimal slice of a three.js node the capture reads. */
export interface RawNode {
  readonly id: number;
  readonly type: string;
  getChildren(): Iterable<RawNode>;
  readonly method?: string;
  readonly op?: string;
  readonly components?: string;
  readonly nodeType?: string | null;
  readonly value?: unknown;
  readonly source?: string; // ColorSpaceNode: source color space
  readonly target?: string; // ColorSpaceNode: target color space
  readonly scope?: unknown;
  readonly conversionType?: unknown;
  readonly inputType?: unknown;
}

/** Infer a type tag (mat3/mat4) from a uniform's matrix value, so the lowering picks the right
 * SPIR-V type even when the node reports no nodeType (e.g. modelNormalMatrix is a mat3 uniform). */
function inferMatrixType(v: unknown): string | undefined {
  if (v && typeof v === "object") {
    const o = v as { isMatrix3?: boolean; isMatrix4?: boolean; elements?: { length: number } };
    if (o.isMatrix3 || o.elements?.length === 9) return "mat3";
    if (o.isMatrix4 || o.elements?.length === 16) return "mat4";
  }
  return undefined;
}

/** Normalize a three.js ConstNode value (Color / Vector{2,3,4} / number) to a number|number[]. */
function normalizeValue(v: unknown): ConstValue | undefined {
  if (typeof v === "number") return v;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.r === "number" && typeof o.g === "number" && typeof o.b === "number") {
      return [o.r as number, o.g as number, o.b as number];
    }
    if (typeof o.x === "number" && typeof o.y === "number") {
      const out = [o.x as number, o.y as number];
      if (typeof o.z === "number") out.push(o.z as number);
      if (typeof o.w === "number") out.push(o.w as number);
      return out;
    }
    if (typeof o.value === "number") return o.value as number; // some const wrappers
  }
  return undefined;
}

/** Walk a built TSL graph into an IrGraph DAG (shared nodes captured once, by id). */
export function captureIr(root: RawNode): IrGraph {
  const nodes = new Map<number, IrNode>();
  const visit = (n: RawNode): number => {
    if (nodes.has(n.id)) return n.id;
    // Reserve the id before recursing so a shared/back-referenced node is captured once.
    const operands: number[] = [];
    const node: IrNode = {
      id: n.id,
      type: n.type,
      operands,
      method: n.method,
      op: n.op,
      components: n.components,
      nodeType: n.nodeType ?? (n.value !== undefined ? inferMatrixType(n.value) : undefined),
      value: n.value !== undefined ? normalizeValue(n.value) : undefined,
      source: typeof n.source === "string" ? n.source : undefined,
      target: typeof n.target === "string" ? n.target : undefined,
      scope: typeof n.scope === "string" ? n.scope : undefined,
      conversionType: typeof n.conversionType === "string" ? n.conversionType : undefined,
      inputType: typeof n.inputType === "string" ? n.inputType : undefined,
    };
    nodes.set(n.id, node);
    for (const child of n.getChildren()) operands.push(visit(child));
    return n.id;
  };
  const rootId = visit(root);
  return { rootId, nodes };
}
