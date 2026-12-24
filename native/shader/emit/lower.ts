// M12 — the compositional lowering registry. Where the per-node coverage emitters
// (coverage/*.ts) each produce a STANDALONE fragment exercising one op, this lowers a node
// as a SUBEXPRESSION: given its operands already lowered to SSA values, it emits the SSA
// line(s) for this node and returns its own SSA value + type. The composer (compose.ts)
// walks a captured IR DAG (capture-ir.ts) and drives this registry in dependency order.
//
// The real work here is types: every value carries a SpirvType, and ops broadcast scalars
// to match vectors (three.js mix(vec3, vec3, float) → FMix needs the float splatted to vec3),
// flatten/extract components for constructors and swizzles, and widen for binary operators.
// Node families beyond the core set below are filled in by the family modules (lower-*.ts).
import type { IrGraph, IrNode } from "./capture-ir.ts";

export type SpirvType = "f32" | "vec2" | "vec3" | "vec4" | "mat3" | "mat4";
export interface LoweredValue {
  readonly ssa: string;
  readonly ty: SpirvType;
}

export const MAT4_TY = "!spirv.matrix<4 x vector<4xf32>>";
export const MAT3_TY = "!spirv.matrix<3 x vector<3xf32>>";

export interface EmitCtx {
  readonly globals: string[]; // spirv.GlobalVariable declarations
  readonly preamble: string[]; // input loads etc. (run before the body)
  readonly body: string[]; // the computation SSA lines
  /** The stage of the module. A lowering refuses inputs that the stage does not have. */
  readonly stage: "vertex" | "fragment";
  fresh(): string;
  /** Declare the uv attribute input once; returns the loaded vec2 SSA. */
  uvInput(): LoweredValue;
  /** Declare a typed vertex-attribute input (tangent/normal/color/…) at the next location and load it. */
  attrInput(ty: SpirvType): LoweredValue;
  /** Declare a uniform of `ty` at the next binding and load it (engine provides the value). */
  uniform(ty: SpirvType): LoweredValue;
}

const COMPS: Record<SpirvType, number> = { f32: 1, vec2: 2, vec3: 3, vec4: 4, mat3: 9, mat4: 16 };
const TY_OF_COMPS: Record<number, SpirvType> = { 1: "f32", 2: "vec2", 3: "vec3", 4: "vec4" };

export function mlirTy(ty: SpirvType): string {
  if (ty === "f32") return "f32";
  if (ty === "mat4") return MAT4_TY;
  if (ty === "mat3") return MAT3_TY;
  return `vector<${COMPS[ty]}xf32>`;
}

/** Promote a value to vec4 with w-padding 1.0 (homogeneous coords for a matrix multiply). */
export function toVec4H(ctx: EmitCtx, v: LoweredValue): LoweredValue {
  if (v.ty === "vec4") return v;
  const parts = v.ty === "f32" ? [v.ssa] : scalars(ctx, v);
  const one = ctx.fresh();
  ctx.body.push(`    ${one} = spirv.Constant 1.0 : f32`);
  while (parts.length < 4) parts.push(one);
  return construct(ctx, parts, "vec4");
}
export function comps(ty: SpirvType): number {
  return COMPS[ty];
}
function flt(n: number): string {
  return Number.isFinite(n) ? n.toExponential(9) : "0.0e+00";
}
/** Map a three.js nodeType (vec2/vec3/vec4/color/float) to a SpirvType. */
export function tyFromNodeType(nodeType: string | undefined): SpirvType {
  switch (nodeType) {
    case "float": return "f32";
    case "vec2": return "vec2";
    case "color":
    case "vec3": return "vec3";
    case "vec4": return "vec4";
    case "mat3": return "mat3";
    case "mat4": return "mat4";
    default: return "vec3";
  }
}

/** Extract one scalar component (index) from a value (or return it if already scalar). */
export function extract(ctx: EmitCtx, v: LoweredValue, i: number): string {
  if (v.ty === "f32") return v.ssa;
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.CompositeExtract ${v.ssa}[${i} : i32] : ${mlirTy(v.ty)}`);
  return r;
}
/** All scalar components of a value, in order. */
export function scalars(ctx: EmitCtx, v: LoweredValue): string[] {
  return Array.from({ length: comps(v.ty) }, (_, i) => extract(ctx, v, i));
}
/** Build a value of `ty` from a flat list of scalar SSA names. */
export function construct(ctx: EmitCtx, parts: string[], ty: SpirvType): LoweredValue {
  if (ty === "f32") return { ssa: parts[0]!, ty };
  const r = ctx.fresh();
  const sig = parts.map(() => "f32").join(", ");
  ctx.body.push(`    ${r} = spirv.CompositeConstruct ${parts.join(", ")} : (${sig}) -> ${mlirTy(ty)}`);
  return { ssa: r, ty };
}
/** Coerce a value to `ty`: pass through if it matches, splat a scalar, or pad/truncate a vector
 * (extra components 0). Matrices never participate (the matrix-multiply path handles those). */
export function broadcast(ctx: EmitCtx, v: LoweredValue, ty: SpirvType): LoweredValue {
  if (v.ty === ty) return v;
  if (ty === "mat4" || v.ty === "mat4") throw new Error(`cannot coerce ${v.ty} <-> ${ty}`);
  if (v.ty === "f32") return construct(ctx, Array(comps(ty)).fill(v.ssa), ty);
  // vector → vector: keep the leading components, pad the rest with 0.
  const parts = scalars(ctx, v).slice(0, comps(ty));
  if (parts.length < comps(ty)) {
    const zero = ctx.fresh();
    ctx.body.push(`    ${zero} = spirv.Constant 0.0 : f32`);
    while (parts.length < comps(ty)) parts.push(zero);
  }
  return construct(ctx, parts, ty);
}
export function constant(ctx: EmitCtx, value: number | readonly number[]): LoweredValue {
  const r = ctx.fresh();
  if (typeof value === "number") {
    ctx.body.push(`    ${r} = spirv.Constant ${flt(value)} : f32`);
    return { ssa: r, ty: "f32" };
  }
  const ty = TY_OF_COMPS[value.length] ?? "vec3";
  ctx.body.push(`    ${r} = spirv.Constant dense<[${value.map(flt).join(", ")}]> : ${mlirTy(ty)}`);
  return { ssa: r, ty };
}

/**
 * A graph that this emitter cannot compile correctly. The emitter refuses it
 * instead of emitting a module with a different result, and the shader keeps
 * the runtime path.
 */
export class UnsupportedShader extends Error {
  constructor(node: IrNode, reason: string) {
    super(`cannot compile ${node.type} (#${node.id}): ${reason}`);
    this.name = "UnsupportedShader";
  }
}

/** A node lowering: emit this node given its operands' lowered values. */
export type NodeLowering = (node: IrNode, ops: readonly LoweredValue[], ctx: EmitCtx) => LoweredValue;

// --- the core registry (mix-gradient node set); families extend REGISTRY ---

const SWIZZLE_INDEX: Record<string, number> = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3 };

/** Nodes that just hold/forward their single operand's value (no computation). */
const PASSTHROUGH = (_n: IrNode, ops: readonly LoweredValue[]) => ops[0]!;

export const REGISTRY: Record<string, NodeLowering> = {
  // Structural passthroughs — a VarNode just holds its single operand's value; the materialized
  // graph wrappers (Varying/SubBuild/Context/Stack/Assign) forward their value too.
  VarNode: PASSTHROUGH,
  VaryingNode: PASSTHROUGH,
  SubBuild: PASSTHROUGH,
  ContextNode: PASSTHROUGH,
  StackNode: PASSTHROUGH,
  AssignNode: PASSTHROUGH,

  ConstNode: (n, _ops, ctx) => {
    // three.js threads a shared valueless sentinel ConstNode (id 1) through some wrappers — e.g.
    // Const()/Var() attach it as a metadata operand. A passthrough parent discards it, but the
    // composer still lowers every operand, so emit a harmless dead 0 rather than throwing. A real
    // const always carries its value.
    if (n.value === undefined) return constant(ctx, 0);
    return constant(ctx, n.value);
  },

  // Engine input (a vertex attribute interpolated into the fragment shader). The vec2 case is uv
  // — the canonical location-0 input the render harness feeds. Wider attributes (tangent vec4,
  // normal/position vec3, color vec4) declare a typed input at the next free location.
  AttributeNode: (n, _ops, ctx) => {
    const ty = tyFromNodeType(n.nodeType);
    return ty === "vec2" ? ctx.uvInput() : ctx.attrInput(ty);
  },

  // Swizzle: gather the named components from the source.
  SplitNode: (n, ops, ctx) => {
    const src = ops[0]!;
    const idx = [...(n.components ?? "x")].map((c) => SWIZZLE_INDEX[c] ?? 0);
    const parts = idx.map((i) => extract(ctx, src, i));
    return construct(ctx, parts, TY_OF_COMPS[parts.length] ?? "f32");
  },

  // Constructor: concatenate all operand components into the target vecN.
  JoinNode: (n, ops, ctx) => {
    const parts = ops.flatMap((o) => scalars(ctx, o));
    return construct(ctx, parts, tyFromNodeType(n.nodeType));
  },
  ConvertNode: (n, ops, ctx) => {
    const target = tyFromNodeType(n.nodeType);
    if (ops[0]!.ty === target) return ops[0]!;
    const parts = scalars(ctx, ops[0]!).slice(0, comps(target));
    while (parts.length < comps(target)) parts.push(parts[parts.length - 1]!);
    return construct(ctx, parts, target);
  },

  // Uniforms: a UniformNode declares a uniform and loads it (the engine binds the value at
  // runtime). Its type is read from nodeType (default vec3 — the common position/direction
  // case). The UniformGroupNode operand is buffer metadata, not a value — a harmless placeholder.
  UniformNode: (n, _ops, ctx) => ctx.uniform(tyFromNodeType(n.nodeType)),
  UniformGroupNode: (_n, _ops, ctx) => constant(ctx, 0),
  // The model/view/projection matrices are mat4 uniforms.
  ModelNode: (_n, _ops, ctx) => ctx.uniform("mat4"),

  // Math + operators dispatch off method/op (filled out by the family modules).
  MathNode: (n, ops, ctx) => lowerMath(n.method ?? "", ops, ctx),
  OperatorNode: (n, ops, ctx) => lowerOperator(n.op ?? "", ops, ctx),
};

/** Widen two values to a common type (scalar broadcasts to the vector), returning both + the type. */
export function widen(ctx: EmitCtx, a: LoweredValue, b: LoweredValue): [LoweredValue, LoweredValue, SpirvType] {
  const ty = comps(a.ty) >= comps(b.ty) ? a.ty : b.ty;
  return [broadcast(ctx, a, ty), broadcast(ctx, b, ty), ty];
}

/** A math/operator lowering: given operand values, emit and return the result value. */
export type OpLowering = (ops: readonly LoweredValue[], ctx: EmitCtx) => LoweredValue;

/** Math method (MathNode.method) → lowering. Family modules extend this map. */
export const MATH: Record<string, OpLowering> = {
  mix: (ops, ctx) => {
    const ty = ops[0]!.ty;
    const [a, b, t] = [broadcast(ctx, ops[0]!, ty), broadcast(ctx, ops[1]!, ty), broadcast(ctx, ops[2]!, ty)];
    const r = ctx.fresh();
    ctx.body.push(`    ${r} = spirv.GL.FMix ${a.ssa} : ${mlirTy(ty)}, ${b.ssa} : ${mlirTy(ty)}, ${t.ssa} : ${mlirTy(ty)} -> ${mlirTy(ty)}`);
    return { ssa: r, ty };
  },
};

/** Operator symbol (OperatorNode.op) → lowering. Family modules extend this map. */
export const OP: Record<string, OpLowering> = {};

const ARITH: Record<string, string> = { "+": "spirv.FAdd", "-": "spirv.FSub", "*": "spirv.FMul", "/": "spirv.FDiv" };
for (const [sym, fn] of Object.entries(ARITH)) {
  OP[sym] = (ops, ctx) => {
    const [a, b, ty] = widen(ctx, ops[0]!, ops[1]!);
    const r = ctx.fresh();
    ctx.body.push(`    ${r} = ${fn} ${a.ssa}, ${b.ssa} : ${mlirTy(ty)}`);
    return { ssa: r, ty };
  };
}
// Matrix multiply: mat4 * vec → MatrixTimesVector (promote the vector to homogeneous vec4).
// This is the model/view transform used by positionWorld / normalWorld etc.
OP["*"] = (ops, ctx) => {
  const a = ops[0]!, b = ops[1]!;
  // Matrix × matrix (transform composition, e.g. cameraViewMatrix * modelWorldMatrix). SPIR-V
  // multiplies as Mᴬ·Mᴮ via MatrixTimesMatrix; the result is a matrix of the same shape.
  if ((a.ty === "mat4" && b.ty === "mat4") || (a.ty === "mat3" && b.ty === "mat3")) {
    const t = mlirTy(a.ty);
    const r = ctx.fresh();
    ctx.body.push(`    ${r} = spirv.MatrixTimesMatrix ${a.ssa}, ${b.ssa} : ${t}, ${t} -> ${t}`);
    return { ssa: r, ty: a.ty };
  }
  if (a.ty === "mat4" || b.ty === "mat4") {
    const mat = a.ty === "mat4" ? a : b;
    const vec = a.ty === "mat4" ? b : a;
    const v4 = toVec4H(ctx, vec);
    const r = ctx.fresh();
    ctx.body.push(`    ${r} = spirv.MatrixTimesVector ${mat.ssa}, ${v4.ssa} : ${MAT4_TY}, vector<4xf32> -> vector<4xf32>`);
    return { ssa: r, ty: "vec4" };
  }
  if (a.ty === "mat3" || b.ty === "mat3") {
    // mat3 × vec3 → vec3 (no homogeneous promotion; the 3×3 is e.g. the normal matrix).
    const mat = a.ty === "mat3" ? a : b;
    const vec = broadcast(ctx, a.ty === "mat3" ? b : a, "vec3");
    const r = ctx.fresh();
    ctx.body.push(`    ${r} = spirv.MatrixTimesVector ${mat.ssa}, ${vec.ssa} : ${MAT3_TY}, vector<3xf32> -> vector<3xf32>`);
    return { ssa: r, ty: "vec3" };
  }
  const [x, y, ty] = widen(ctx, a, b);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FMul ${x.ssa}, ${y.ssa} : ${mlirTy(ty)}`);
  return { ssa: r, ty };
};

// cbrt(x) = sign(x) * pow(|x|, 1/3) — no single SPIR-V op, exact identity.
MATH.cbrt = (ops, ctx) => {
  const x = ops[0]!;
  const ty = x.ty;
  const sg = ctx.fresh();
  ctx.body.push(`    ${sg} = spirv.GL.FSign ${x.ssa} : ${mlirTy(ty)}`);
  const ab = ctx.fresh();
  ctx.body.push(`    ${ab} = spirv.GL.FAbs ${x.ssa} : ${mlirTy(ty)}`);
  const third = broadcast(ctx, constant(ctx, 1 / 3), ty);
  const pw = ctx.fresh();
  ctx.body.push(`    ${pw} = spirv.GL.Pow ${ab}, ${third.ssa} : ${mlirTy(ty)}`);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FMul ${sg}, ${pw} : ${mlirTy(ty)}`);
  return { ssa: r, ty };
};

// transformDirection(dir, matrix) = normalize(transform of dir, ignoring translation). Dispatches
// on the matrix's actual type: mat3 multiplies the vec3 directly; mat4 uses homogeneous vec4 (w=0,
// so translation drops) and takes .xyz. Lives here because it needs the matrix machinery.
//
// Operand order is not fixed across three.js call sites (some capture as [matrix, dir], some as
// [dir, matrix]), so we identify the matrix operand by type rather than position — the other
// operand is the direction. The lazy camera/model matrices are typed mat4 by the compose-time
// hint pass (compose.ts inferHints) before they reach here.
MATH.transformDirection = (ops, ctx) => {
  const mat = ops.find((o) => o.ty === "mat3" || o.ty === "mat4");
  if (!mat) throw new Error(`transformDirection expects a matrix operand, got [${ops.map((o) => o.ty).join(", ")}]`);
  const dir = broadcast(ctx, ops.find((o) => o !== mat) ?? ops[0]!, "vec3");
  let tv3: string;
  if (mat.ty === "mat3") {
    const r = ctx.fresh();
    ctx.body.push(`    ${r} = spirv.MatrixTimesVector ${mat.ssa}, ${dir.ssa} : ${MAT3_TY}, vector<3xf32> -> vector<3xf32>`);
    tv3 = r;
  } else if (mat.ty === "mat4") {
    const zero = ctx.fresh();
    ctx.body.push(`    ${zero} = spirv.Constant 0.0 : f32`);
    const v4 = construct(ctx, [...scalars(ctx, dir), zero], "vec4");
    const tv = ctx.fresh();
    ctx.body.push(`    ${tv} = spirv.MatrixTimesVector ${mat.ssa}, ${v4.ssa} : ${MAT4_TY}, vector<4xf32> -> vector<4xf32>`);
    tv3 = construct(ctx, scalars(ctx, { ssa: tv, ty: "vec4" }).slice(0, 3), "vec3").ssa;
  } else {
    throw new Error(`transformDirection expects a matrix operand, got ${mat.ty}`);
  }
  const n = ctx.fresh();
  ctx.body.push(`    ${n} = spirv.GL.Normalize ${tv3} : vector<3xf32>`);
  return { ssa: n, ty: "vec3" };
};

/** Register a scalar/vector-shape-preserving unary GL op (sin/cos/abs/…): result type = operand. */
export function registerGlUnary(map: Record<string, string>): void {
  for (const [method, op] of Object.entries(map)) {
    MATH[method] = (ops, ctx) => {
      const r = ctx.fresh();
      ctx.body.push(`    ${r} = ${op} ${ops[0]!.ssa} : ${mlirTy(ops[0]!.ty)}`);
      return { ssa: r, ty: ops[0]!.ty };
    };
  }
}
registerGlUnary({
  sin: "spirv.GL.Sin", cos: "spirv.GL.Cos", tan: "spirv.GL.Tan",
  abs: "spirv.GL.FAbs", floor: "spirv.GL.Floor", ceil: "spirv.GL.Ceil",
  fract: "spirv.GL.Fract", sign: "spirv.GL.FSign", sqrt: "spirv.GL.Sqrt",
  exp: "spirv.GL.Exp", log: "spirv.GL.Log", normalize: "spirv.GL.Normalize",
});

export function lowerOperator(op: string, ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue {
  const fn = OP[op];
  if (!fn) throw new Error(`no lowering for operator '${op}'`);
  return fn(ops, ctx);
}
export function lowerMath(method: string, ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue {
  const fn = MATH[method];
  if (!fn) throw new Error(`no lowering for math method '${method}'`);
  return fn(ops, ctx);
}

export type { IrGraph };
