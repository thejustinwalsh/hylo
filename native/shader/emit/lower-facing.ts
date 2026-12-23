// M12 — FrontFacingNode and FlipNode lowerings for the general emitter.
//
// Registered (2 node types):
//
//   FrontFacingNode → FrontFacing built-in (i1 Input) → spirv.Select → f32
//     SPIR-V has gl_FrontFacing as a bool (i1) Input; our type system has no bool,
//     so we convert to f32 immediately: 1.0 if front-facing, 0.0 if back-facing.
//     Declaration pattern:
//       spirv.GlobalVariable @frontFacing built_in("FrontFacing") : !spirv.ptr<i1, Input>
//     Load + Select:
//       %ff_addr = spirv.mlir.addressof @frontFacing : !spirv.ptr<i1, Input>
//       %ff_i1   = spirv.Load "Input" %ff_addr : i1
//       %ff_one  = spirv.Constant 1.0e+00 : f32
//       %ff_zero = spirv.Constant 0.0e+00 : f32
//       %ff_f32  = spirv.Select %ff_i1, %ff_one, %ff_zero : i1, f32
//     Result: { ssa: %ff_f32, ty: "f32" }
//
//     The `, Input>` in `!spirv.ptr<i1, Input>` matches compose.ts's interface-
//     variable regex `/,\s*(Input|Output)>/`, so @frontFacing is automatically
//     included in the spirv.EntryPoint interface list.
//
//   FlipNode → for each component named in n.components, emit (1.0 - component);
//              pass all other components through unchanged. Result type = input type.
//     Semantics: FlipNode.components is a string of channel names, e.g. "y" or "xy".
//     These match three.js vectorComponents order (x/y/z/w). The flip formula is:
//       flipped_channel = 1.0 - source_channel
//     and the result is reconstructed via CompositeConstruct.
//     Single-component sources (f32) always flip their sole channel.
//     Example: vec2(0.3, 0.7).flipY() → vec2(0.3, 1.0 - 0.7) = vec2(0.3, 0.3).
//
// Both lowerings are side-effect registered into REGISTRY on import.

import {
  REGISTRY,
  type EmitCtx,
  type IrNode,
  type LoweredValue,
  type SpirvType,
  construct,
  scalars,
} from "./lower.ts";

// ---------------------------------------------------------------------------
// Per-ctx memo: declare @frontFacing GlobalVariable exactly once per module.
// ---------------------------------------------------------------------------

interface FrontFacingSlot {
  i1Ssa: string; // the loaded i1 bool SSA
}

const ffMemo = new WeakMap<EmitCtx, FrontFacingSlot>();

// ---------------------------------------------------------------------------
// FrontFacingNode → FrontFacing built-in (i1 Input) → spirv.Select → f32
// ---------------------------------------------------------------------------

REGISTRY.FrontFacingNode = (
  _node: IrNode,
  _ops: readonly LoweredValue[],
  ctx: EmitCtx,
): LoweredValue => {
  let slot = ffMemo.get(ctx);
  if (!slot) {
    // Declare the FrontFacing built-in input once per module.
    // Note: `, Input>` in the type string matches compose.ts's interface-variable
    // regex, so this variable is included in the spirv.EntryPoint interface list.
    ctx.globals.push(
      `  spirv.GlobalVariable @frontFacing built_in("FrontFacing") : !spirv.ptr<i1, Input>`,
    );

    // Load in the preamble (hoisted before body, like lower-index.ts).
    const addrSsa = "%ff_addr";
    const i1Ssa = "%ff_i1";
    ctx.preamble.push(
      `    ${addrSsa} = spirv.mlir.addressof @frontFacing : !spirv.ptr<i1, Input>`,
    );
    ctx.preamble.push(`    ${i1Ssa} = spirv.Load "Input" ${addrSsa} : i1`);

    slot = { i1Ssa };
    ffMemo.set(ctx, slot);
  }

  // Convert i1 → f32 via spirv.Select: 1.0 when front-facing, 0.0 when back-facing.
  // Pattern mirrors i1ToF32 in lower-logic.ts (verified: spirv.Select %bool, %one, %zero : i1, f32).
  const one = ctx.fresh();
  const zero = ctx.fresh();
  const r = ctx.fresh();
  ctx.body.push(`    ${one} = spirv.Constant 1.000000000e+00 : f32`);
  ctx.body.push(`    ${zero} = spirv.Constant 0.000000000e+00 : f32`);
  ctx.body.push(`    ${r} = spirv.Select ${slot.i1Ssa}, ${one}, ${zero} : i1, f32`);
  return { ssa: r, ty: "f32" };
};

// ---------------------------------------------------------------------------
// FlipNode → flip named components (1.0 - x), pass others through
//
// n.components is a string of channel names in vectorComponents order (x/y/z/w /
// r/g/b/a / s/t/p/q). We only need to know which slots to flip: iterate the
// source's component count, flip channels whose letter appears in n.components.
// ---------------------------------------------------------------------------

// Maps all three.js component alias letters to XYZW slot indices.
const COMP_INDEX: Record<string, number> = {
  x: 0, y: 1, z: 2, w: 3,
  r: 0, g: 1, b: 2, a: 3,
  s: 0, t: 1, p: 2, q: 3,
};

// Component count for each SpirvType.
const COMP_COUNT: Record<SpirvType, number> = {
  f32: 1, vec2: 2, vec3: 3, vec4: 4, mat3: 9, mat4: 16,
};

REGISTRY.FlipNode = (
  node: IrNode,
  ops: readonly LoweredValue[],
  ctx: EmitCtx,
): LoweredValue => {
  const src = ops[0]!;
  const ty = src.ty;
  const flipChars = new Set((node.components ?? "").split("").map((c) => c));

  // Build the set of slot indices to flip.
  const flipSlots = new Set<number>();
  for (const ch of flipChars) {
    const idx = COMP_INDEX[ch];
    if (idx !== undefined) flipSlots.add(idx);
  }

  // Single-component (f32): always has exactly one channel at slot 0.
  if (ty === "f32") {
    // Always flip the single channel regardless of which component name was used.
    const one = ctx.fresh();
    const r = ctx.fresh();
    ctx.body.push(`    ${one} = spirv.Constant 1.000000000e+00 : f32`);
    ctx.body.push(`    ${r} = spirv.FSub ${one}, ${src.ssa} : f32`);
    return { ssa: r, ty: "f32" };
  }

  // Vector: extract each component, flip the named slots, reconstruct.
  const count = COMP_COUNT[ty];
  const srcScalars = scalars(ctx, src); // Array<ssa string>, length = count
  const outParts: string[] = [];

  for (let i = 0; i < count; i++) {
    const compSsa = srcScalars[i]!;
    if (flipSlots.has(i)) {
      const one = ctx.fresh();
      const flipped = ctx.fresh();
      ctx.body.push(`    ${one} = spirv.Constant 1.000000000e+00 : f32`);
      ctx.body.push(`    ${flipped} = spirv.FSub ${one}, ${compSsa} : f32`);
      outParts.push(flipped);
    } else {
      outParts.push(compSsa);
    }
  }

  return construct(ctx, outParts, ty);
};
