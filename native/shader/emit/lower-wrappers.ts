// M12 — wrapper and passthrough node lowerings for the general emitter.
//
// BypassNode, IsolateNode and DebugNode are transparent: three.js gives them
// the value of their first operand, so the lowering forwards it.
//
//   BypassNode  (operands: [outputNode, callNode])
//     three.js evaluates callNode for its side effect and returns outputNode.
//     A compiled fragment has no such side effect to reproduce.
//
//   IsolateNode  (operands: [node])
//     A cache scope of the NodeBuilder. The deprecated `cache()` helper still
//     creates it in r184.
//
//   DebugNode  (operands: [node])
//     Logs the shader code of the node at build time.
//
// ParameterNode and BitcastNode are refused. Each had a lowering that produced
// a valid module with a different result:
//
//   ParameterNode  (leaf)
//     A function parameter. Its value comes from the call that binds it, and
//     the captured graph has no such call, so there is no value to emit. The
//     old lowering emitted a zero vector.
//
//   BitcastNode  (operands: [valueNode])
//     Reads the bits of a float as an integer, or the reverse. Every value of
//     this emitter is an f32, and an f32 cannot hold the bits of an i32 or u32:
//     only integers up to 2^24 survive. The old lowering forwarded the operand,
//     so floatBitsToInt(0.5) gave 0.5 instead of 1056964608. It needs integer
//     values in the emitter. capture-ir.ts now records the two types of the cast.

import {
  REGISTRY,
  UnsupportedShader,
  type EmitCtx,
  type IrNode,
  type LoweredValue,
} from "./lower.ts";

// ---------------------------------------------------------------------------
// BypassNode — forward the output (operand 0); ignore the call (operand 1)
// ---------------------------------------------------------------------------
REGISTRY.BypassNode = (_node: IrNode, ops: readonly LoweredValue[], _ctx: EmitCtx): LoweredValue =>
  ops[0]!;

// ---------------------------------------------------------------------------
// IsolateNode — forward the wrapped value (operand 0)
// ---------------------------------------------------------------------------
REGISTRY.IsolateNode = (_node: IrNode, ops: readonly LoweredValue[], _ctx: EmitCtx): LoweredValue =>
  ops[0]!;

// ---------------------------------------------------------------------------
// DebugNode — forward the wrapped value (operand 0)
// ---------------------------------------------------------------------------
REGISTRY.DebugNode = (_node: IrNode, ops: readonly LoweredValue[], _ctx: EmitCtx): LoweredValue =>
  ops[0]!;

// ---------------------------------------------------------------------------
// ParameterNode — refused: no call binds the parameter.
// ---------------------------------------------------------------------------
REGISTRY.ParameterNode = (node: IrNode): LoweredValue => {
  throw new UnsupportedShader(node, "the parameter is not bound to a value");
};

// ---------------------------------------------------------------------------
// BitcastNode — refused: an f32 value cannot carry integer bits.
// ---------------------------------------------------------------------------
REGISTRY.BitcastNode = (node: IrNode): LoweredValue => {
  const cast = `${node.inputType ?? "?"} to ${node.conversionType ?? "?"}`;
  throw new UnsupportedShader(node, `bitcast ${cast} needs integer values, and the emitter has only f32`);
};
