// M12 — wrapper and passthrough node lowerings for the general emitter.
//
// Each node type registered here is either a transparent structural wrapper
// (forward its single operand's SSA value as-is) or a leaf that must synthesise
// a zero of the declared type because it carries no real operand (ParameterNode).
//
// Registered (5 node types):
//
//   BypassNode  (operands: [outputNode, callNode])
//     three.js semantics: evaluate callNode for its side-effect, return outputNode.
//     In our AOT path there are no runtime side-effects to reproduce, so we forward
//     ops[0] (the output value). ops[1] is the void call — its SSA result is already
//     emitted by the composer as a dependency, but nothing in our fragment reads it.
//
//   IsolateNode  (operands: [node])
//     three.js semantics: wrap a node in a fresh cache scope so it is re-evaluated
//     independently of the surrounding cache context. The cache scoping is entirely
//     a NodeBuilder build-time mechanism; in the compiled SSA graph the wrapped node
//     is just its value. Forward ops[0].
//     Note: IsolateNode is not exported directly from three.tsl.js r184; the deprecated
//     `cache()` helper still creates IsolateNode instances, so the class name IS seen in
//     live graphs. The lowering is registered here for those graphs.
//
//   DebugNode  (operands: [node])
//     three.js semantics: log the node's shader code to the console during build; the
//     value is the wrapped node's value unchanged. Forward ops[0].
//
//   ParameterNode  (operands: none — leaf)
//     three.js semantics: a named shader parameter (function argument) of the declared
//     nodeType. In our fragment-shader AOT context ParameterNodes appear as function
//     parameters that have no caller to bind them — no operand is present in the DAG.
//     We emit a zero constant of the declared type as a correct-type placeholder. This
//     is correct for graphs that use ParameterNode as a typed placeholder; graphs that
//     rely on runtime binding are out of scope for the current AOT lane.
//
//   BitcastNode  (operands: [valueNode])
//     three.js semantics: reinterpret the IEEE 754 bits of a float value as an integer
//     type (floatBitsToInt / floatBitsToUint) or vice-versa (intBitsToFloat /
//     uintBitsToFloat). The conversionType / inputType fields (which encode the
//     direction) are constructor-time properties of the three.js node object — they are
//     not among the IrNode attributes that capture-ir.ts preserves (method/op/components/
//     nodeType/value). Without those fields we cannot distinguish floatBitsToInt from
//     intBitsToFloat at lowering time.
//
//     Beyond the capture gap, our SSA type system is f32-only: SpirvType has no i32/u32
//     variants, so there is no SSA slot to carry integer bits. Emitting spirv.Bitcast
//     f32 → i32 would produce an untyped hole in the DAG that every downstream consumer
//     (which expects an f32 SSA name) would silently misuse.
//
//     Decision: forward ops[0]. The input value passes through with its float identity
//     intact — semantically lossy for the int-bits cases, but structurally safe. Graphs
//     that actually depend on the integer bit pattern (e.g. custom hash functions using
//     floatBitsToUint) need integer SSA support (a future SpirvType extension) before
//     they can be faithfully compiled. A follow-up extension point is to capture
//     conversionType/inputType in IrNode and branch on them here once i32/u32 SSA lands.

import {
  REGISTRY,
  constant,
  tyFromNodeType,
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
// ParameterNode — leaf: emit a zero of the declared type.
// The node carries no operands (it is a function-parameter declaration, not a
// computed value), so we synthesise a zero constant of the correct SpirvType.
// The COMPS-1 path (f32) emits `spirv.Constant 0.0 : f32`; vector paths emit
// a dense zero vector via the existing constant() helper.
// ---------------------------------------------------------------------------
REGISTRY.ParameterNode = (node: IrNode, _ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const ty = tyFromNodeType(node.nodeType);
  // Build a zero scalar/vector matching the declared type.
  // constant() with a number always emits a scalar f32; passing an array gives
  // the vector dense form. mat3/mat4 parameters are not meaningful in the
  // fragment-shader leaf context — fall back to f32 zero for those.
  if (ty === "f32") return constant(ctx, 0);
  if (ty === "vec2") return constant(ctx, [0, 0] as const);
  if (ty === "vec3") return constant(ctx, [0, 0, 0] as const);
  if (ty === "vec4") return constant(ctx, [0, 0, 0, 0] as const);
  // mat3 / mat4 — out of scope for parameter placeholders; return scalar zero.
  return constant(ctx, 0);
};

// ---------------------------------------------------------------------------
// BitcastNode — forward ops[0]; see module-level comment for the limitation.
// ---------------------------------------------------------------------------
REGISTRY.BitcastNode = (_node: IrNode, ops: readonly LoweredValue[], _ctx: EmitCtx): LoweredValue =>
  ops[0]!;
