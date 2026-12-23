// M12 — compositional lowerings for TSL logical and bitwise operators.
// Mutates the shared OP map (imported by reference from lower.ts) so that any
// shader graph using these operators composes without touching lower.ts itself.
//
// Operator symbols (verified by probe 2026-06-11 against three.js 0.184.0):
//   and       → OperatorNode op="&&"   (logical AND)
//   or        → OperatorNode op="||"   (logical OR)
//   not       → OperatorNode op="!"    (logical NOT, unary)
//   xor       → OperatorNode op="^^"   (logical XOR)
//   bitAnd    → OperatorNode op="&"    (bitwise AND)
//   bitOr     → OperatorNode op="|"    (bitwise OR)
//   bitXor    → OperatorNode op="^"    (bitwise XOR)
//   shiftLeft → OperatorNode op="<<"   (shift left)
//   shiftRight→ OperatorNode op=">>"   (shift right)
//
// Type contract: our type system carries only SpirvType (f32/vec2/vec3/vec4).
// Logical operators require i1 (bool) operands; bitwise/shift require i32.
// Neither can flow between SSA values in fragment stage as our SpirvType, so:
//
//   LOGICAL (&&, ||, !, ^^):
//     1. Convert each f32 operand to i1 via FUnordNotEqual with 0.0.
//     2. Apply spirv.LogicalAnd/Or/Not/LogicalNotEqual on i1 values.
//     3. Convert i1 result back to f32 via spirv.Select(%bool, 1.0, 0.0).
//     Result type: f32 (scalar only — vector operands reduced to component 0).
//
//   BITWISE (&, |, ^, <<, >>):
//     1. Convert f32 operand(s) to i32 via spirv.ConvertFToS.
//     2. Apply the bitwise/shift op on i32 values.
//     3. Convert i32 result back to f32 via spirv.ConvertSToF.
//     Result type: f32 (scalar only — vector operands reduced to component 0).
//
// Syntax confirmed against coverage/operators.ts (the grounded spirv op shapes).
import {
  OP,
  extract,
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

/**
 * Convert a scalar f32 SSA value to i1 via FUnordNotEqual with 0.0.
 * Returns the i1 SSA name (not a LoweredValue — i1 has no SpirvType in our system).
 */
function f32ToI1(ctx: EmitCtx, f32Ssa: string): string {
  const zero = ctx.fresh();
  ctx.body.push(`    ${zero} = spirv.Constant 0.000000000e+00 : f32`);
  const bit = ctx.fresh();
  ctx.body.push(`    ${bit} = spirv.FUnordNotEqual ${f32Ssa}, ${zero} : f32`);
  return bit;
}

/** Convert an i1 SSA value back to f32 0.0/1.0 via spirv.Select. */
function i1ToF32(ctx: EmitCtx, bitSsa: string): LoweredValue {
  const one = ctx.fresh();
  const zero = ctx.fresh();
  ctx.body.push(`    ${one} = spirv.Constant 1.000000000e+00 : f32`);
  ctx.body.push(`    ${zero} = spirv.Constant 0.000000000e+00 : f32`);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.Select ${bitSsa}, ${one}, ${zero} : i1, f32`);
  return { ssa: r, ty: "f32" };
}

/** Convert a scalar f32 SSA value to i32 via ConvertFToS. */
function f32ToI32(ctx: EmitCtx, f32Ssa: string): string {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.ConvertFToS ${f32Ssa} : f32 to i32`);
  return r;
}

/** Convert an i32 SSA value back to f32 via ConvertSToF. */
function i32ToF32(ctx: EmitCtx, i32Ssa: string): LoweredValue {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.ConvertSToF ${i32Ssa} : i32 to f32`);
  return { ssa: r, ty: "f32" };
}

// ---------------------------------------------------------------------------
// Logical operators: &&, ||, !, ^^
// ---------------------------------------------------------------------------

/** Binary logical op: f32 → i1 → spirv.LogicalX → i1 → f32. */
function logicalBinary(spirvOp: string): (ops: readonly LoweredValue[], ctx: EmitCtx) => LoweredValue {
  return (ops, ctx) => {
    const a = scalar0(ctx, ops[0]!);
    const b = scalar0(ctx, ops[1]!);
    const ai1 = f32ToI1(ctx, a.ssa);
    const bi1 = f32ToI1(ctx, b.ssa);
    const c = ctx.fresh();
    ctx.body.push(`    ${c} = ${spirvOp} ${ai1}, ${bi1} : i1`);
    return i1ToF32(ctx, c);
  };
}

/** Unary logical op: f32 → i1 → spirv.LogicalNot → i1 → f32. */
function logicalUnary(spirvOp: string): (ops: readonly LoweredValue[], ctx: EmitCtx) => LoweredValue {
  return (ops, ctx) => {
    const a = scalar0(ctx, ops[0]!);
    const ai1 = f32ToI1(ctx, a.ssa);
    const c = ctx.fresh();
    ctx.body.push(`    ${c} = ${spirvOp} ${ai1} : i1`);
    return i1ToF32(ctx, c);
  };
}

OP["&&"] = logicalBinary("spirv.LogicalAnd");
OP["||"] = logicalBinary("spirv.LogicalOr");
OP["!"]  = logicalUnary("spirv.LogicalNot");

// xor: no spirv.LogicalXor — use LogicalNotEqual (two bools differ ↔ XOR is true).
// Verified: spirv.LogicalNotEqual is the standard SPIR-V logical XOR idiom and
// maps to ^^ in GLSL, which is what TSL's xor() produces.
OP["^^"] = logicalBinary("spirv.LogicalNotEqual");

// ---------------------------------------------------------------------------
// Bitwise operators: &, |, ^, <<, >>
// ---------------------------------------------------------------------------

/** Binary bitwise op: f32 → i32 → spirv.BitwiseX → i32 → f32. */
function bitwiseBinary(spirvOp: string): (ops: readonly LoweredValue[], ctx: EmitCtx) => LoweredValue {
  return (ops, ctx) => {
    const a = scalar0(ctx, ops[0]!);
    const b = scalar0(ctx, ops[1]!);
    const ai32 = f32ToI32(ctx, a.ssa);
    const bi32 = f32ToI32(ctx, b.ssa);
    const r = ctx.fresh();
    ctx.body.push(`    ${r} = ${spirvOp} ${ai32}, ${bi32} : i32`);
    return i32ToF32(ctx, r);
  };
}

/** Unary bitwise op: f32 → i32 → spirv.Not → i32 → f32 (bitwise complement, TSL bitNot / `~`). */
function bitwiseUnary(spirvOp: string): (ops: readonly LoweredValue[], ctx: EmitCtx) => LoweredValue {
  return (ops, ctx) => {
    const a = scalar0(ctx, ops[0]!);
    const ai32 = f32ToI32(ctx, a.ssa);
    const r = ctx.fresh();
    ctx.body.push(`    ${r} = ${spirvOp} ${ai32} : i32`);
    return i32ToF32(ctx, r);
  };
}

OP["&"] = bitwiseBinary("spirv.BitwiseAnd");
OP["|"] = bitwiseBinary("spirv.BitwiseOr");
OP["^"] = bitwiseBinary("spirv.BitwiseXor");
OP["~"] = bitwiseUnary("spirv.Not");

// ---------------------------------------------------------------------------
// Shift operators: <<, >>
// Syntax: spirv.ShiftLeftLogical %base, %shift : i32, i32
// (base type and shift amount type are both listed — different from bitwise.)
// ---------------------------------------------------------------------------

function shiftOp(spirvOp: string): (ops: readonly LoweredValue[], ctx: EmitCtx) => LoweredValue {
  return (ops, ctx) => {
    const base = scalar0(ctx, ops[0]!);
    const shift = scalar0(ctx, ops[1]!);
    const bi32 = f32ToI32(ctx, base.ssa);
    const si32 = f32ToI32(ctx, shift.ssa);
    const r = ctx.fresh();
    ctx.body.push(`    ${r} = ${spirvOp} ${bi32}, ${si32} : i32, i32`);
    return i32ToF32(ctx, r);
  };
}

OP["<<"] = shiftOp("spirv.ShiftLeftLogical");
OP[">>"] = shiftOp("spirv.ShiftRightLogical");
