// M12 — sampled-image lowerings for the general emitter.
//
// Registers REGISTRY entries for every texture-sample node type that maps to
// spirv.ImageSampleImplicitLod (the combined-image-sampler family).  The grounded
// MLIR pattern (confirmed working in coverage/textures.ts) drives all three variants:
//
//   TextureNode / ViewportTextureNode / ViewportSharedTextureNode /
//   ViewportDepthTextureNode / NormalMapNode
//     → Dim2D, vec2 coord (uvInput() when no explicit coord, else ops[1])
//
//   CubeTextureNode
//     → Cube, vec3 coord (ops[1] or zero-extended from uvInput())
//
//   Texture3DNode
//     → Dim3D, vec3 coord (ops[1] or zero-extended from uvInput())
//
// Skipped:
//   TextureSizeNode   — OpImageQuerySize; different opcode + quirky in this MLIR build.
//   StorageTextureNode — compute-side storage image (OpImageRead/OpImageWrite); not a
//                        sampled-image and not a fragment-stage concern.
//
// Binding allocation:
//   Each distinct TextureNode object in the composed module gets one combined-image-sampler
//   GlobalVariable at descriptor set 2, binding N (N = 0, 1, 2 … per module).  Set 2 is
//   chosen to avoid conflicts with the UBO set used by compose.ts (set 0..N, binding 0).
//   A per-ctx WeakMap records the {name, ptrTy, sampledImageTy} for each node so that
//   multiple uses of the same texture (shared node id — deduped by compose.ts's own memo
//   before this lowering runs) still emit only one GlobalVariable declaration.  The WeakMap
//   also holds a module-level counter so the binding indices are monotonically increasing
//   within one composed module.
//
// Relationship to compose.ts EntryPoint:
//   UniformConstant globals are NOT interface variables in SPIR-V v1.0, so they are rightly
//   excluded from the EntryPoint interface list.  compose.ts's iface filter already skips
//   them (the regex /,\s*(Input|Output)>/ won't match UniformConstant), so no change to
//   compose.ts is needed.

import {
  REGISTRY,
  type EmitCtx,
  type IrNode,
  type LoweredValue,
  broadcast,
  construct,
  mlirTy,
} from "./lower.ts";

// ---------------------------------------------------------------------------
// SPIR-V image type strings — one per dimension.
// ---------------------------------------------------------------------------

const IMAGE_2D =
  "!spirv.sampled_image<!spirv.image<f32, Dim2D, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>";
const IMAGE_CUBE =
  "!spirv.sampled_image<!spirv.image<f32, Cube, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>";
const IMAGE_3D =
  "!spirv.sampled_image<!spirv.image<f32, Dim3D, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>";

type ImageTy = typeof IMAGE_2D | typeof IMAGE_CUBE | typeof IMAGE_3D;
type CoordTy = "vec2" | "vec3";

// ---------------------------------------------------------------------------
// Per-ctx state: a shared binding counter and a per-node slot memo.
// ---------------------------------------------------------------------------

interface TexCtxState {
  nextBinding: number;
}

interface TexSlot {
  name: string; // "@tex0", "@tex1", …
  sampledImageTy: ImageTy;
  ptrTy: string; // "!spirv.ptr<IMAGE_TY, UniformConstant>"
}

const ctxState = new WeakMap<EmitCtx, TexCtxState>();
// Keyed by the IrNode object — compose.ts calls each lowering at most once per node id,
// so this is belt-and-suspenders for any multi-module usage where the same IrNode lands
// in two different EmitCtx instances.
const nodeMemo = new WeakMap<IrNode, WeakMap<EmitCtx, TexSlot>>();

function getOrAllocSlot(node: IrNode, ctx: EmitCtx, imageTy: ImageTy): TexSlot {
  // Ensure a per-ctx map exists for this node.
  let nodeMap = nodeMemo.get(node);
  if (!nodeMap) {
    nodeMap = new WeakMap<EmitCtx, TexSlot>();
    nodeMemo.set(node, nodeMap);
  }
  const existing = nodeMap.get(ctx);
  if (existing) return existing;

  // Allocate the next binding in this ctx's texture set (set=2).
  let state = ctxState.get(ctx);
  if (!state) {
    state = { nextBinding: 0 };
    ctxState.set(ctx, state);
  }
  const binding = state.nextBinding++;
  const name = `@tex${binding}`;
  const ptrTy = `!spirv.ptr<${imageTy}, UniformConstant>`;

  ctx.globals.push(`  spirv.GlobalVariable ${name} bind(2, ${binding}) : ${ptrTy}`);

  const slot: TexSlot = { name, sampledImageTy: imageTy, ptrTy };
  nodeMap.set(ctx, slot);
  return slot;
}

// ---------------------------------------------------------------------------
// Core sample emitter: load the sampler + ImageSampleImplicitLod → vec4.
// ---------------------------------------------------------------------------

function emitSample(
  node: IrNode,
  ctx: EmitCtx,
  imageTy: ImageTy,
  coord: LoweredValue,
  coordTy: CoordTy,
): LoweredValue {
  const slot = getOrAllocSlot(node, ctx, imageTy);
  const mlirCoordTy = mlirTy(coordTy);

  // Coerce coord to the expected width.
  const coordCoerced = broadcast(ctx, coord, coordTy);

  const addrSsa = ctx.fresh();
  const samplerSsa = ctx.fresh();
  const resultSsa = ctx.fresh();

  ctx.body.push(
    `    ${addrSsa} = spirv.mlir.addressof ${slot.name} : ${slot.ptrTy}`,
  );
  ctx.body.push(
    `    ${samplerSsa} = spirv.Load "UniformConstant" ${addrSsa} : ${slot.sampledImageTy}`,
  );
  ctx.body.push(
    `    ${resultSsa} = spirv.ImageSampleImplicitLod ${samplerSsa}, ${coordCoerced.ssa} : ${slot.sampledImageTy}, ${mlirCoordTy} -> vector<4xf32>`,
  );

  return { ssa: resultSsa, ty: "vec4" };
}

// ---------------------------------------------------------------------------
// Coord extraction helpers.
// ---------------------------------------------------------------------------

/** For a Dim2D node: use ops[1] if present and vec2-compatible, else fall back to uvInput(). */
function resolveCoord2D(ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue {
  const coord = ops[1];
  if (coord) return coord; // broadcast() in emitSample handles vec3→vec2 truncation
  return ctx.uvInput();
}

/** For Cube/Dim3D: use ops[1] if present, else zero-extend uvInput() to vec3. */
function resolveCoord3D(ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue {
  const coord = ops[1];
  if (coord) return coord;
  // Fall back: extend the vec2 UV with a 0 z-component.
  const uv = ctx.uvInput();
  const zero = ctx.fresh();
  ctx.body.push(`    ${zero} = spirv.Constant 0.0 : f32`);
  return construct(ctx, [uv.ssa, zero, zero], "vec3");
}

// ---------------------------------------------------------------------------
// REGISTRY entries — texture-sample node types.
// ---------------------------------------------------------------------------

// --- Dim2D family ---

/** texture(tex, uv) — the standard 2-D sampled texture. */
REGISTRY.TextureNode = (node: IrNode, ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue =>
  emitSample(node, ctx, IMAGE_2D, resolveCoord2D(ops, ctx), "vec2");

/** viewportTexture() — samples the rendered viewport as a 2-D texture. */
REGISTRY.ViewportTextureNode = (node: IrNode, ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue =>
  emitSample(node, ctx, IMAGE_2D, resolveCoord2D(ops, ctx), "vec2");

/** viewportSharedTexture() — shared viewport read; same image type as ViewportTextureNode. */
REGISTRY.ViewportSharedTextureNode = (node: IrNode, ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue =>
  emitSample(node, ctx, IMAGE_2D, resolveCoord2D(ops, ctx), "vec2");

/** viewportDepthTexture() — depth-buffer read; still Dim2D / RGBA (spirv-cross promotes). */
REGISTRY.ViewportDepthTextureNode = (node: IrNode, ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue =>
  emitSample(node, ctx, IMAGE_2D, resolveCoord2D(ops, ctx), "vec2");

/** normalMap(tex) — samples a tangent-space normal map texture. Returns vec4; caller swizzles xyz. */
REGISTRY.NormalMapNode = (node: IrNode, ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  // NormalMapNode's single operand is the already-lowered TextureNode (vec4). Pass it through.
  // The TextureNode lowering above has already emitted the sample; we just forward the result.
  const texSample = ops[0];
  if (texSample) return texSample;
  // Degenerate case (no child texture): sample with uvInput() and return the result.
  return emitSample(node, ctx, IMAGE_2D, ctx.uvInput(), "vec2");
};

// --- Cube family ---

/** cubeTexture(tex, dir) — samples a cube-map texture with a 3-D direction vector. */
REGISTRY.CubeTextureNode = (node: IrNode, ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue =>
  emitSample(node, ctx, IMAGE_CUBE, resolveCoord3D(ops, ctx), "vec3");

// --- Dim3D family ---

/** texture3D(tex, uvw) — samples a 3-D volumetric texture. */
REGISTRY.Texture3DNode = (node: IrNode, ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue =>
  emitSample(node, ctx, IMAGE_3D, resolveCoord3D(ops, ctx), "vec3");
