// M12 — compositional lowerings for TSL math methods not covered by lower.ts's initial set.
// This module mutates the shared MATH and OP maps (imported by reference from lower.ts) so
// that any MathNode method registered here is available to the composer without touching
// lower.ts itself.
//
// Covered here, grouped by shape:
//   Unary GL scalar     : acos, acosh, asin, asinh, atan (1-arg), atanh, cosh, exp2,
//                         inversesqrt, log2, round, sinh, tanh
//   Binary GL scalar    : pow, min, max (broadcast 2nd to match 1st type)
//   Binary non-GL scalar: mod — TSL emits OperatorNode op="%" → OP["%"] = spirv.FMod
//   Ternary GL          : clamp (FClamp — single op, 3 operands)
//   Reduce (vec→f32)    : dot (spirv.Dot), length (GL.Length), distance (GL.Distance)
//   Vector-preserving   : cross (GL.Cross), reflect (GL.Reflect)
//
// NOTE on TSL method vs operator routing: TSL's add()/sub()/mul()/div()/mod() all produce
// OperatorNode (op=+/-/*/÷/%), not MathNode — so they route through OP, not MATH.
// add/sub/mul/div are already handled by lower.ts; mod (%) is registered here.
//
// Skipped (require multi-op expansion, not a single spirv op): saturate (FClamp with
// hardcoded 0/1), smoothstep, step, radians, degrees, trunc, refract.
import {
  MATH,
  OP,
  broadcast,
  widen,
  mlirTy,
  registerGlUnary,
  type LoweredValue,
  type EmitCtx,
} from "./lower.ts";

// ---------------------------------------------------------------------------
// Unary GL scalar: same shape as the ones in lower.ts registerGlUnary — just
// the ones that weren't included in the initial call.
// ---------------------------------------------------------------------------
registerGlUnary({
  acos:        "spirv.GL.Acos",
  acosh:       "spirv.GL.Acosh",
  asin:        "spirv.GL.Asin",
  asinh:       "spirv.GL.Asinh",
  atan:        "spirv.GL.Atan",
  atanh:       "spirv.GL.Atanh",
  cosh:        "spirv.GL.Cosh",
  exp2:        "spirv.GL.Exp2",
  inversesqrt: "spirv.GL.InverseSqrt",
  log2:        "spirv.GL.Log2",
  round:       "spirv.GL.Round",
  sinh:        "spirv.GL.Sinh",
  tanh:        "spirv.GL.Tanh",
});

// ---------------------------------------------------------------------------
// Binary GL scalar/vector-preserving helpers: result type = first operand's
// type; second operand is broadcast to match.
// ---------------------------------------------------------------------------
function registerGlBinary(map: Record<string, string>): void {
  for (const [method, op] of Object.entries(map)) {
    MATH[method] = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
      const ty = ops[0]!.ty;
      const a = ops[0]!;
      const b = broadcast(ctx, ops[1]!, ty);
      const r = ctx.fresh();
      ctx.body.push(`    ${r} = ${op} ${a.ssa}, ${b.ssa} : ${mlirTy(ty)}`);
      return { ssa: r, ty };
    };
  }
}

registerGlBinary({
  pow: "spirv.GL.Pow",
  min: "spirv.GL.FMin",
  max: "spirv.GL.FMax",
});

// ---------------------------------------------------------------------------
// mod → OP["%"] = spirv.FMod
// TSL's mod() produces OperatorNode op="%" (same routing as +/-/*/÷ in lower.ts).
// ---------------------------------------------------------------------------
OP["%"] = (ops, ctx) => {
  const ty = ops[0]!.ty;
  const a = ops[0]!;
  const b = broadcast(ctx, ops[1]!, ty);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FMod ${a.ssa}, ${b.ssa} : ${mlirTy(ty)}`);
  return { ssa: r, ty };
};

// ---------------------------------------------------------------------------
// Ternary: clamp → spirv.GL.FClamp
// Three operands: (value, min, max).  All broadcast to the type of the first.
// ---------------------------------------------------------------------------
MATH.clamp = (ops, ctx) => {
  const ty = ops[0]!.ty;
  const a = ops[0]!;
  const lo = broadcast(ctx, ops[1]!, ty);
  const hi = broadcast(ctx, ops[2]!, ty);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.GL.FClamp ${a.ssa}, ${lo.ssa}, ${hi.ssa} : ${mlirTy(ty)}`);
  return { ssa: r, ty };
};

// ---------------------------------------------------------------------------
// Reduce ops: vector operands, scalar (f32) result.
// spirv.Dot  : one type annotation,  "%a, %b : vector<Nxf32> -> f32"
// GL.Length  : one operand,          "%a : vector<Nxf32> -> f32"
// GL.Distance: two operands,         "%a, %b : vector<Nxf32>, vector<Nxf32> -> f32"
// ---------------------------------------------------------------------------
MATH.dot = (ops, ctx) => {
  const [a, b, ty] = widen(ctx, ops[0]!, ops[1]!);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.Dot ${a.ssa}, ${b.ssa} : ${mlirTy(ty)} -> f32`);
  return { ssa: r, ty: "f32" };
};

MATH.length = (ops, ctx) => {
  const v = ops[0]!;
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.GL.Length ${v.ssa} : ${mlirTy(v.ty)} -> f32`);
  return { ssa: r, ty: "f32" };
};

MATH.distance = (ops, ctx) => {
  const [a, b, ty] = widen(ctx, ops[0]!, ops[1]!);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.GL.Distance ${a.ssa}, ${b.ssa} : ${mlirTy(ty)}, ${mlirTy(ty)} -> f32`);
  return { ssa: r, ty: "f32" };
};

// difference(a, b) = abs(a − b), component-wise; result keeps the (widened) operand type.
MATH.difference = (ops, ctx) => {
  const [a, b, ty] = widen(ctx, ops[0]!, ops[1]!);
  const d = ctx.fresh();
  ctx.body.push(`    ${d} = spirv.FSub ${a.ssa}, ${b.ssa} : ${mlirTy(ty)}`);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.GL.FAbs ${d} : ${mlirTy(ty)}`);
  return { ssa: r, ty };
};

// ---------------------------------------------------------------------------
// Vector-preserving binary ops: both operands are the same vector type; result
// is the same vector type.  cross requires vec3; reflect works on any vecN.
// ---------------------------------------------------------------------------
MATH.cross = (ops, ctx) => {
  const [a, b, ty] = widen(ctx, ops[0]!, ops[1]!);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.GL.Cross ${a.ssa}, ${b.ssa} : ${mlirTy(ty)}`);
  return { ssa: r, ty };
};

MATH.reflect = (ops, ctx) => {
  const [a, b, ty] = widen(ctx, ops[0]!, ops[1]!);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.GL.Reflect ${a.ssa}, ${b.ssa} : ${mlirTy(ty)}`);
  return { ssa: r, ty };
};
