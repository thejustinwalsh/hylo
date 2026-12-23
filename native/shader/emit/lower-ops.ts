// M12 — compositional lowerings for TSL comparison operators and the conditional (select)
// expression. Mutates the shared OP map and REGISTRY (both imported by reference from lower.ts)
// so that any shader graph using these operators composes without modifying lower.ts or compose.ts.
//
// Node shapes (verified by probe 2026-06-10):
//   lessThan/lessThanEqual/greaterThan/greaterThanEqual/equal/notEqual →
//     OperatorNode, op = "<" / "<=" / ">" / ">=" / "==" / "!="  → OP[sym]
//   select(cond, a, b) → ConditionalNode (three.js class), three children in order
//     [condition, trueValue, falseValue]                          → REGISTRY["ConditionalNode"]
//
// Type contract: SPIR-V's bool type (i1) cannot flow between SSA values in the fragment stage
// because our type system carries only SpirvType (f32/vec2/vec3/vec4).  Every comparison
// therefore immediately selects 1.0 / 0.0 so its result is a plain f32 the rest of the graph
// can consume. The ConditionalNode lowering inverts that: it re-derives the i1 from the f32
// guard with a "not-equal-to-zero" test before the final spirv.Select.
//
// Comparison operands: scalars only. If either operand is a vector we extract component 0;
// the result is always f32. This keeps the implementation simple and correct — vector-wise
// comparisons would need a bvecN type we don't yet carry.
//
// Skipped in this module (need bool/int plumbing outside current scope):
//   and, or, not   — LogicalAnd/Or/Not operate on i1, not f32
//   bitAnd, bitOr, bitXor, shiftLeft, shiftRight — BitwiseAnd/Xor/ShiftLeft/Right need i32
import {
  OP,
  REGISTRY,
  widen,
  extract,
  constant,
  mlirTy,
  type LoweredValue,
  type EmitCtx,
} from "./lower.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Extract scalar component 0 of v (pass through if already f32). */
function scalar0(ctx: EmitCtx, v: LoweredValue): LoweredValue {
  if (v.ty === "f32") return v;
  return { ssa: extract(ctx, v, 0), ty: "f32" };
}

/** Emit a float comparison that returns f32 0.0 or 1.0 (not i1). */
function fcmp(spirvOp: string): (ops: readonly LoweredValue[], ctx: EmitCtx) => LoweredValue {
  return (ops, ctx) => {
    const a = scalar0(ctx, ops[0]!);
    const b = scalar0(ctx, ops[1]!);
    const c = ctx.fresh();
    ctx.body.push(`    ${c} = ${spirvOp} ${a.ssa}, ${b.ssa} : f32`);
    // spirv.FOrd* / spirv.FUnord* yield i1; promote to f32 via Select(c, 1.0, 0.0).
    const one = ctx.fresh();
    const zero = ctx.fresh();
    ctx.body.push(`    ${one} = spirv.Constant 1.000000000e+00 : f32`);
    ctx.body.push(`    ${zero} = spirv.Constant 0.000000000e+00 : f32`);
    const r = ctx.fresh();
    ctx.body.push(`    ${r} = spirv.Select ${c}, ${one}, ${zero} : i1, f32`);
    return { ssa: r, ty: "f32" };
  };
}

// ---------------------------------------------------------------------------
// Comparison operators → OP
// ---------------------------------------------------------------------------
OP["<"]  = fcmp("spirv.FOrdLessThan");
OP["<="] = fcmp("spirv.FOrdLessThanEqual");
OP[">"]  = fcmp("spirv.FOrdGreaterThan");
OP[">="] = fcmp("spirv.FOrdGreaterThanEqual");
OP["=="] = fcmp("spirv.FOrdEqual");
OP["!="] = fcmp("spirv.FUnordNotEqual");

// ---------------------------------------------------------------------------
// ConditionalNode → REGISTRY
//
// TSL's select(cond, a, b) compiles to a ConditionalNode with three children
// [condition, trueValue, falseValue].  By the time we see it here, `ops[0]`
// is already a lowered f32 (0.0 = false, 1.0 = true) from a prior comparison.
// We convert that guard back to i1, then emit spirv.Select.
// ---------------------------------------------------------------------------
REGISTRY["ConditionalNode"] = (node, ops, ctx) => {
  // ops[0] = condition (f32 0/1), ops[1] = true branch, ops[2] = false branch
  const cond = scalar0(ctx, ops[0]!);
  const zero = constant(ctx, 0);
  // Re-derive i1: true when cond != 0.0
  const ci = ctx.fresh();
  ctx.body.push(`    ${ci} = spirv.FUnordNotEqual ${cond.ssa}, ${zero.ssa} : f32`);
  // Widen the two branches to a common type.
  const [tv, fv, ty] = widen(ctx, ops[1]!, ops[2]!);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.Select ${ci}, ${tv.ssa}, ${fv.ssa} : i1, ${mlirTy(ty)}`);
  return { ssa: r, ty };
};
