// M12 — vertex and instance index built-ins for the general emitter.
//
//   IndexNode scope "vertex"   → VertexIndex built-in   (i32 Input) → ConvertSToF → f32
//   IndexNode scope "instance" → InstanceIndex built-in (i32 Input) → ConvertSToF → f32
//
// Both built-ins exist only in the vertex stage. three.js passes them to a
// fragment shader through a flat varying that its vertex shader writes. This
// compiler emits no vertex stage, so a fragment module refuses an IndexNode.
// The old lowering read VertexIndex in the fragment module for every scope,
// which is not valid SPIR-V and gave an instance index the vertex's number.
//
// "draw" and any other scope are refused in every stage: there is no lowering
// for DrawIndex yet.
//
// The index is converted to f32 because every value of this emitter is an f32.
// That is exact up to 2^24.
//
// InstanceNode, InstancedMeshNode and BatchNode are not registered: they need a
// real mesh and cannot be built without a renderer.

import {
  REGISTRY,
  UnsupportedShader,
  type EmitCtx,
  type IrNode,
  type LoweredValue,
} from "./lower.ts";

const BUILT_INS: Record<string, string> = { vertex: "VertexIndex", instance: "InstanceIndex" };

// One declaration of each built-in per module: a second one is an MLIR redefinition error.
const declared = new WeakMap<EmitCtx, Map<string, string>>();

REGISTRY.IndexNode = (node: IrNode, _ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const builtIn = BUILT_INS[node.scope ?? ""];
  if (!builtIn) throw new UnsupportedShader(node, `no lowering for the index scope '${node.scope}'`);
  if (ctx.stage !== "vertex")
    throw new UnsupportedShader(
      node,
      `${builtIn} exists only in the vertex stage, and no vertex stage passes it to this one`,
    );
  let slots = declared.get(ctx);
  if (!slots) declared.set(ctx, (slots = new Map()));
  let loaded = slots.get(builtIn);
  if (!loaded) {
    const name = `@${node.scope}Index`;
    ctx.globals.push(`  spirv.GlobalVariable ${name} built_in("${builtIn}") : !spirv.ptr<i32, Input>`);
    const address = `%${node.scope}_index_addr`;
    loaded = `%${node.scope}_index`;
    ctx.preamble.push(`    ${address} = spirv.mlir.addressof ${name} : !spirv.ptr<i32, Input>`);
    ctx.preamble.push(`    ${loaded} = spirv.Load "Input" ${address} : i32`);
    slots.set(builtIn, loaded);
  }
  const value = ctx.fresh();
  ctx.body.push(`    ${value} = spirv.ConvertSToF ${loaded} : i32 to f32`);
  return { ssa: value, ty: "f32" };
};
