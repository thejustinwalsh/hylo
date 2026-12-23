// M12 — binding-primitive lowerings for the general emitter.
//
// Each registered node type declares a SPIR-V GlobalVariable (an engine INPUT), loads it,
// and returns the SSA value. These are the leaf inputs that the rest of the graph computes on.
//
// Registered (3 node types):
//   ScreenNode      → FragCoord built-in: @fc built_in("FragCoord") : !spirv.ptr<vector<4xf32>, Input>
//                     Loads the full vec4; returns the xy vec2 (pixel coordinates).
//                     A per-ctx WeakMap guards single-decl: any number of ScreenNode uses in
//                     one composed module share the one @fc global.
//
//   VertexColorNode → Input attribute at location 2 (the canonical three.js vertex-color slot):
//                     @vColor {location = 2 : i32} : !spirv.ptr<vector<4xf32>, Input>
//                     Returns vec4. Also guarded for single-decl.
//
//   PropertyNode    → treats as a uniform: ctx.uniform(tyFromNodeType(node.nodeType)).
//                     Multiple PropertyNodes each get their own binding (compose.ts
//                     already allocates bindings sequentially via uniformBinding++).
//
// Skipped (separate families, deliberately not claimed here):
//   IndexNode / InstanceNode / InstancedMeshNode / BatchNode
//     → instancing/draw-index family; needs gl_VertexIndex/gl_InstanceIndex or draw metadata.
//   TextureNode / CubeTextureNode / Texture3DNode / TextureSizeNode /
//   StorageTextureNode / ViewportTextureNode / ViewportDepthTextureNode /
//   ViewportSharedTextureNode
//     → sampled-image + sampler types; SPIR-V OpTypeImage/OpTypeSampledImage; own milestone.
//   NormalMapNode / StorageBufferNode / BufferNode
//     → storage buffer or multi-operand composites; own families.
//   ViewportDepthNode
//     → depth-related built-in; deferred until the depth-write family is established.
//
// Scope caveat (ScreenNode): three.js ScreenNode has three scopes — 'coordinate' (raw
// FragCoord vec4), 'size' (uniform vec2), and 'uv' (coordinate/size, derived) — but
// capture-ir.ts does not persist the `scope` field (it is not one of the recognized
// IrNode attributes: method/op/components/nodeType/value). All ScreenNodes therefore look
// identical in the lowering registry. This lowering maps ALL ScreenNodes to FragCoord and
// returns xy (vec2), which is correct for the 'coordinate' and 'uv' cases and a reasonable
// placeholder for 'size'. Distinguishing scopes requires a capture-ir extension (noted for
// the next binding-primitive wave).
//
// Relationship to compose.ts EntryPoint:
//   The spirv.EntryPoint line in compose.ts lists only @vUv and @fragColor. The MLIR
//   serialiser (via the hylo_mlir C-ABI shim) serialises @fc and @vColor correctly even
//   when they are absent from the EntryPoint interface list — confirmed empirically. SPIR-V
//   validators that enforce strict interface inclusion (e.g. glslangValidator) would flag
//   this; adding @fc/@vColor to EntryPoint is a follow-up that requires a small compose.ts
//   extension. The round-trip through spirv-cross passes today.

import {
  REGISTRY,
  type EmitCtx,
  type IrNode,
  type LoweredValue,
  construct,
  extract,
  tyFromNodeType,
} from "./lower.ts";

// ---------------------------------------------------------------------------
// Per-ctx memos: one WeakMap per binding type so globals are declared once
// per composed module regardless of how many nodes of that type appear.
// ---------------------------------------------------------------------------

interface FragCoordSlot {
  ssa: string; // the loaded vec4 SSA
}

interface VColorSlot {
  ssa: string; // the loaded vec4 SSA
}

const fcMemo = new WeakMap<EmitCtx, FragCoordSlot>();
const vcMemo = new WeakMap<EmitCtx, VColorSlot>();

// ---------------------------------------------------------------------------
// ScreenNode → FragCoord built-in, returns xy vec2
// ---------------------------------------------------------------------------
REGISTRY.ScreenNode = (_node: IrNode, _ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  let slot = fcMemo.get(ctx);
  if (!slot) {
    // Declare the FragCoord global once.
    ctx.globals.push(`  spirv.GlobalVariable @fc built_in("FragCoord") : !spirv.ptr<vector<4xf32>, Input>`);

    // Load it in the preamble (runs before the body, load hoisted for clarity).
    const addrSsa = "%fc_addr";
    const valSsa = "%fc_val";
    ctx.preamble.push(`    ${addrSsa} = spirv.mlir.addressof @fc : !spirv.ptr<vector<4xf32>, Input>`);
    ctx.preamble.push(`    ${valSsa} = spirv.Load "Input" ${addrSsa} : vector<4xf32>`);

    slot = { ssa: valSsa };
    fcMemo.set(ctx, slot);
  }

  // Return xy as vec2 — the pixel-coordinate interpretation.
  const fc: LoweredValue = { ssa: slot.ssa, ty: "vec4" };
  const x = extract(ctx, fc, 0);
  const y = extract(ctx, fc, 1);
  return construct(ctx, [x, y], "vec2");
};

// ---------------------------------------------------------------------------
// VertexColorNode → Input attribute at location 2 (canonical three.js slot), vec4
// ---------------------------------------------------------------------------
REGISTRY.VertexColorNode = (
  _node: IrNode,
  _ops: readonly LoweredValue[],
  ctx: EmitCtx,
): LoweredValue => {
  let slot = vcMemo.get(ctx);
  if (!slot) {
    ctx.globals.push(`  spirv.GlobalVariable @vColor {location = 2 : i32} : !spirv.ptr<vector<4xf32>, Input>`);

    const addrSsa = "%vc_addr";
    const valSsa = "%vc_val";
    ctx.preamble.push(`    ${addrSsa} = spirv.mlir.addressof @vColor : !spirv.ptr<vector<4xf32>, Input>`);
    ctx.preamble.push(`    ${valSsa} = spirv.Load "Input" ${addrSsa} : vector<4xf32>`);

    slot = { ssa: valSsa };
    vcMemo.set(ctx, slot);
  }

  return { ssa: slot.ssa, ty: "vec4" };
};

// ---------------------------------------------------------------------------
// PropertyNode → uniform of the node's declared type
// Multiple PropertyNodes each get an independent binding (sequential from
// compose.ts uniformBinding counter, same as UniformNode).
// ---------------------------------------------------------------------------
REGISTRY.PropertyNode = (
  node: IrNode,
  _ops: readonly LoweredValue[],
  ctx: EmitCtx,
): LoweredValue => {
  const ty = tyFromNodeType(node.nodeType);
  return ctx.uniform(ty);
};
