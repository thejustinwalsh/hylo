// M12 — vertex/instance INDEX built-in lowerings for the general emitter.
//
// Registers one node type into REGISTRY:
//
//   IndexNode  → VertexIndex built-in (i32 Input) → ConvertSToF → f32
//
// SCOPE CAVEAT — captureIr does not persist the `scope` field (not in the
// recognised IrNode attribute set: method/op/components/nodeType/value). All
// IndexNode instances therefore look identical in the captured IR regardless of
// whether the TSL graph was built from `vertexIndex` (scope="vertex"),
// `instanceIndex` (scope="instance"), or `drawIndex` (scope="draw"). This
// lowering defaults to VertexIndex for all IndexNode occurrences. Distinguishing
// scopes requires a captureIr extension (add `scope` to IrNode and the capture
// pass), which is tracked as a follow-up.
//
// InstanceNode / InstancedMeshNode / BatchNode are not registered here:
// construction requires a real Mesh/geometry object and cannot be done headlessly
// (building them without a renderer throws or returns a broken node). Those node
// types are left for the instanced-mesh milestone.
//
// Built-in declaration pattern (mirrors lower-bindings.ts):
//   spirv.GlobalVariable @vertexIndex built_in("VertexIndex") : !spirv.ptr<i32, Input>
//   → load via spirv.Load "Input" → i32
//   → convert via spirv.ConvertSToF %i : i32 to f32
//   → return {ssa: %f, ty: "f32"}
//
// A per-ctx WeakMap guards single-declaration-per-module: any number of
// IndexNode uses in one composed module share the one @vertexIndex global.
// (Verified: duplicate built_in("VertexIndex") declarations cause an MLIR
// redefinition error; the WeakMap prevents that.)

import {
  REGISTRY,
  type EmitCtx,
  type IrNode,
  type LoweredValue,
} from "./lower.ts";

// ---------------------------------------------------------------------------
// Per-ctx memo: one entry per ctx so the global is declared exactly once.
// ---------------------------------------------------------------------------

interface VertexIndexSlot {
  ssa: string; // the loaded i32 SSA (we convert to f32 inline on each use)
}

const viMemo = new WeakMap<EmitCtx, VertexIndexSlot>();

// ---------------------------------------------------------------------------
// IndexNode → VertexIndex built-in (i32) → ConvertSToF → f32
//
// Scope note: captureIr drops the .scope field, so we cannot distinguish
// vertexIndex / instanceIndex / drawIndex at lowering time. All IndexNode
// occurrences map to VertexIndex. See module comment above.
// ---------------------------------------------------------------------------
REGISTRY.IndexNode = (_node: IrNode, _ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  let slot = viMemo.get(ctx);
  if (!slot) {
    // Declare the VertexIndex built-in input once per module.
    ctx.globals.push(`  spirv.GlobalVariable @vertexIndex built_in("VertexIndex") : !spirv.ptr<i32, Input>`);

    // Load it in the preamble (hoisted before the body).
    const addrSsa = "%vi_addr";
    const valSsa = "%vi_i32";
    ctx.preamble.push(`    ${addrSsa} = spirv.mlir.addressof @vertexIndex : !spirv.ptr<i32, Input>`);
    ctx.preamble.push(`    ${valSsa} = spirv.Load "Input" ${addrSsa} : i32`);

    slot = { ssa: valSsa };
    viMemo.set(ctx, slot);
  }

  // ConvertSToF: i32 → f32. Each use gets its own SSA name (body lines are
  // cheap and the MLIR/SPIR-V back end will CSE them if needed).
  const f = ctx.fresh();
  ctx.body.push(`    ${f} = spirv.ConvertSToF ${slot.ssa} : i32 to f32`);
  return { ssa: f, ty: "f32" };
};
