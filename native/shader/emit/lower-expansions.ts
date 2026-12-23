// M12 — compositional lowerings for TSL math methods that have no single SPIR-V op.
// Each identity is derived from the grounded formula table in coverage/expansions.ts —
// the same expression trees that gate the M3 coverage pass — so the GPU codepath and
// the formula the test checked against the GLSL spec are the same identity.
//
// This module mutates MATH (imported by reference from lower.ts) via side-effect import,
// consistent with the pattern established by lower-math.ts.
//
// Registered (9):
//   radians       x * (π/180)
//   degrees       x * (180/π)
//   trunc         sign(x) * floor(|x|)
//   oneMinus      1 - x
//   reciprocal    1 / x
//   negate        0 - x
//   inversesqrt   1 / sqrt(x)      (TSL emits method=inversesqrt, lowercase s)
//   smoothstep    t=clamp((x-e0)/(e1-e0),0,1); t*t*(3-2t)  — 3-operand
//   step          (x < edge) ? 0 : 1                        — 2-operand
//
// Skipped (already handled upstream, no work needed here):
//   pow2 / pow3 / pow4  → OperatorNode(op=*); OP["*"] in lower.ts covers them.
//   saturate            → MathNode(method=clamp) with ConstNode 0/1 operands;
//                         MATH.clamp in lower-math.ts covers it.
//   lengthSq            → MathNode(method=dot) on two shared sub-trees;
//                         MATH.dot in lower-math.ts covers it.

import {
  MATH,
  broadcast,
  constant,
  mlirTy,
  type LoweredValue,
  type EmitCtx,
} from "./lower.ts";

const PI = Math.PI;

// ---------------------------------------------------------------------------
// radians(x) = x * (π / 180)
// ---------------------------------------------------------------------------
MATH.radians = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const x = ops[0]!;
  const k = broadcast(ctx, constant(ctx, PI / 180), x.ty);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FMul ${x.ssa}, ${k.ssa} : ${mlirTy(x.ty)}`);
  return { ssa: r, ty: x.ty };
};

// ---------------------------------------------------------------------------
// degrees(x) = x * (180 / π)
// ---------------------------------------------------------------------------
MATH.degrees = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const x = ops[0]!;
  const k = broadcast(ctx, constant(ctx, 180 / PI), x.ty);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FMul ${x.ssa}, ${k.ssa} : ${mlirTy(x.ty)}`);
  return { ssa: r, ty: x.ty };
};

// ---------------------------------------------------------------------------
// trunc(x) = sign(x) * floor(|x|)
// ---------------------------------------------------------------------------
MATH.trunc = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const x = ops[0]!;
  const ty = x.ty;
  const s = ctx.fresh();
  ctx.body.push(`    ${s} = spirv.GL.FSign ${x.ssa} : ${mlirTy(ty)}`);
  const a = ctx.fresh();
  ctx.body.push(`    ${a} = spirv.GL.FAbs ${x.ssa} : ${mlirTy(ty)}`);
  const f = ctx.fresh();
  ctx.body.push(`    ${f} = spirv.GL.Floor ${a} : ${mlirTy(ty)}`);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FMul ${s}, ${f} : ${mlirTy(ty)}`);
  return { ssa: r, ty };
};

// ---------------------------------------------------------------------------
// oneMinus(x) = 1 - x
// ---------------------------------------------------------------------------
MATH.oneMinus = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const x = ops[0]!;
  const one = broadcast(ctx, constant(ctx, 1), x.ty);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FSub ${one.ssa}, ${x.ssa} : ${mlirTy(x.ty)}`);
  return { ssa: r, ty: x.ty };
};

// ---------------------------------------------------------------------------
// reciprocal(x) = 1 / x
// ---------------------------------------------------------------------------
MATH.reciprocal = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const x = ops[0]!;
  const one = broadcast(ctx, constant(ctx, 1), x.ty);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FDiv ${one.ssa}, ${x.ssa} : ${mlirTy(x.ty)}`);
  return { ssa: r, ty: x.ty };
};

// ---------------------------------------------------------------------------
// negate(x) = 0 - x
// ---------------------------------------------------------------------------
MATH.negate = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const x = ops[0]!;
  const zero = broadcast(ctx, constant(ctx, 0), x.ty);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FSub ${zero.ssa}, ${x.ssa} : ${mlirTy(x.ty)}`);
  return { ssa: r, ty: x.ty };
};

// ---------------------------------------------------------------------------
// inversesqrt(x) = 1 / sqrt(x)
// TSL emits MathNode with method="inversesqrt" (all lowercase) for inverseSqrt().
// ---------------------------------------------------------------------------
MATH.inversesqrt = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const x = ops[0]!;
  const sq = ctx.fresh();
  ctx.body.push(`    ${sq} = spirv.GL.Sqrt ${x.ssa} : ${mlirTy(x.ty)}`);
  const one = broadcast(ctx, constant(ctx, 1), x.ty);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FDiv ${one.ssa}, ${sq} : ${mlirTy(x.ty)}`);
  return { ssa: r, ty: x.ty };
};

// ---------------------------------------------------------------------------
// step(edge, x) = (x < edge) ? 0 : 1
// ops[0] = edge, ops[1] = x  (scalar only: spirv.FOrdLessThan requires f32)
// ---------------------------------------------------------------------------
MATH.step = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const edge = ops[0]!;
  const x = ops[1]!;
  // FOrdLessThan requires f32 operands; step on vectors is element-wise — handled
  // by the stepElement path. Restrict to f32 and bail gracefully on vector inputs.
  if (x.ty !== "f32" || edge.ty !== "f32") {
    throw new Error(`step: vector operands not supported in lower-expansions (ty=${x.ty})`);
  }
  const cmp = ctx.fresh();
  ctx.body.push(`    ${cmp} = spirv.FOrdLessThan ${x.ssa}, ${edge.ssa} : f32`);
  const zero = constant(ctx, 0);
  const one = constant(ctx, 1);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.Select ${cmp}, ${zero.ssa}, ${one.ssa} : i1, f32`);
  return { ssa: r, ty: "f32" };
};

// ---------------------------------------------------------------------------
// smoothstep(e0, e1, x):
//   t = clamp((x - e0) / (e1 - e0), 0, 1)
//   result = t * t * (3 - 2*t)
// ops[0] = e0, ops[1] = e1, ops[2] = x  (scalar only for the same reason as step)
// ---------------------------------------------------------------------------
MATH.smoothstep = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const e0 = ops[0]!;
  const e1 = ops[1]!;
  const x = ops[2]!;
  if (x.ty !== "f32") {
    throw new Error(`smoothstep: vector operands not supported in lower-expansions (ty=${x.ty})`);
  }

  // (x - e0)
  const xme0 = ctx.fresh();
  ctx.body.push(`    ${xme0} = spirv.FSub ${x.ssa}, ${e0.ssa} : f32`);

  // (e1 - e0)
  const e1me0 = ctx.fresh();
  ctx.body.push(`    ${e1me0} = spirv.FSub ${e1.ssa}, ${e0.ssa} : f32`);

  // (x - e0) / (e1 - e0)
  const div = ctx.fresh();
  ctx.body.push(`    ${div} = spirv.FDiv ${xme0}, ${e1me0} : f32`);

  // clamp(div, 0, 1)
  const czero = constant(ctx, 0);
  const cone = constant(ctx, 1);
  const t = ctx.fresh();
  ctx.body.push(`    ${t} = spirv.GL.FClamp ${div}, ${czero.ssa}, ${cone.ssa} : f32`);

  // t * t
  const t2 = ctx.fresh();
  ctx.body.push(`    ${t2} = spirv.FMul ${t}, ${t} : f32`);

  // 2 * t
  const ctwo = constant(ctx, 2);
  const twot = ctx.fresh();
  ctx.body.push(`    ${twot} = spirv.FMul ${ctwo.ssa}, ${t} : f32`);

  // 3 - 2*t
  const cthree = constant(ctx, 3);
  const poly = ctx.fresh();
  ctx.body.push(`    ${poly} = spirv.FSub ${cthree.ssa}, ${twot} : f32`);

  // t*t * (3 - 2*t)
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FMul ${t2}, ${poly} : f32`);
  return { ssa: r, ty: "f32" };
};
