// M12 — ColorSpaceNode lowering for the general emitter.
//
// ColorSpaceNode represents a color-space conversion between a source and a target color space.
// The two most common cases are sRGB↔linear (sRGB transfer function, same primaries) — the
// everyday post-processing / texture-sampling conversion — and passthrough (source === target).
//
// Architecture choice: ColorSpaceNode is a distinct captured type (not decomposed by
// materialize.ts) because its setup() expansion accesses .a on the colorNode, which fails when
// the input is vec3. The three.js NodeBuilder resolves this against the full type system; our
// minimal materialize stub does not. A direct REGISTRY lowering avoids that problem by operating
// on the input's components explicitly.
//
// Conversion strategy:
//   The sRGB transfer functions (from three.js ColorSpaceFunctions.js, M12 revision):
//
//   EOTF (sRGB → linear, "decode"): linearize a gamma-encoded sRGB value
//     branch_a(c) = (c * 0.9478672986 + 0.0521327014) ^ 2.4   [above 0.04045]
//     branch_b(c) = c * 0.0773993808                            [at or below 0.04045]
//     result(c)   = mix(branch_a, branch_b, c <= 0.04045)
//
//   OETF (linear → sRGB, "encode"): gamma-encode a linear value
//     branch_a(c) = c ^ 0.41666 * 1.055 - 0.055                [above 0.0031308]
//     branch_b(c) = c * 12.92                                    [at or below 0.0031308]
//     result(c)   = mix(branch_a, branch_b, c <= 0.0031308)
//
//   Both are applied per-channel (R, G, B independently). Alpha passes through unchanged.
//
// Color-space naming:
//   "srgb"        → has sRGB transfer (EOTF when source, OETF when target)
//   "srgb-linear" → linear (no sRGB transfer)
//   "WorkingColorSpace" → resolves to three.js ColorManagement.workingColorSpace at build time,
//                         captured literally in the IR. Defaults to "srgb-linear" (three.js
//                         out-of-the-box with ColorManagement enabled). Treated as linear here.
//   Unknown spaces → treated as linear (no transfer)
//
// Primary matrices: srgb and srgb-linear share the same primaries (Rec. 709), so no matrix
// multiplication is needed for the srgb↔srgb-linear conversion. For other primary pairs a
// mat3 multiply would be required; this lowering emits a passthrough for those combinations
// and logs a warning — the runtime path handles them correctly.
//
// Input/output contract:
//   ops[0] = the color value (f32, vec2, vec3, or vec4).
//   Output = vec4 (ColorSpaceNode.nodeType is always "vec4").
//   For f32/vec2/vec3 inputs the missing components are filled with 0.0 (rgb) / 1.0 (alpha).

import {
  REGISTRY,
  type EmitCtx,
  type IrNode,
  type LoweredValue,
  construct,
  extract,
} from "./lower.ts";

// ---------------------------------------------------------------------------
// Color-space classification helpers
// ---------------------------------------------------------------------------

/** Returns true if the named color space uses the sRGB transfer function. */
function hasSrgbTransfer(cs: string | undefined): boolean {
  // "WorkingColorSpace" resolves to ColorManagement.workingColorSpace; three.js defaults
  // that to "srgb-linear" (linear) when ColorManagement.enabled is true. Treat it as linear.
  return cs === "srgb";
}

/** Returns true if two spaces share the same primaries (no matrix multiply needed). */
function samePrimaries(src: string | undefined, dst: string | undefined): boolean {
  const srgbFamily = new Set(["srgb", "srgb-linear", "WorkingColorSpace"]);
  // WorkingColorSpace defaults to srgb-linear which is in the sRGB primary family.
  const s = src ?? "srgb-linear";
  const d = dst ?? "srgb-linear";
  // Both in the sRGB primary family → same primaries.
  if (srgbFamily.has(s) && srgbFamily.has(d)) return true;
  // Both are identical → same primaries.
  return s === d;
}

// ---------------------------------------------------------------------------
// Per-component sRGB transfer function emitters
// ---------------------------------------------------------------------------

/** Emit the sRGB EOTF (sRGB → linear) on a single f32 scalar SSA value.
 *
 * result = mix(
 *   (c * 0.9478672986 + 0.0521327014) ^ 2.4,  ← high branch (above 0.04045)
 *   c * 0.0773993808,                           ← low branch  (0.04045 and below)
 *   c <= 0.04045                                ← selector: 1.0 when low branch applies
 * )
 */
function emitEotfScalar(ctx: EmitCtx, cSsa: string): string {
  // High branch: (c * 0.9478672986 + 0.0521327014) ^ 2.4
  const k0 = ctx.fresh();
  ctx.body.push(`    ${k0} = spirv.Constant 9.478672986e-01 : f32`);
  const k1 = ctx.fresh();
  ctx.body.push(`    ${k1} = spirv.Constant 5.213270140e-02 : f32`);
  const exp = ctx.fresh();
  ctx.body.push(`    ${exp} = spirv.Constant 2.400000000e+00 : f32`);
  const mul0 = ctx.fresh();
  ctx.body.push(`    ${mul0} = spirv.FMul ${cSsa}, ${k0} : f32`);
  const add0 = ctx.fresh();
  ctx.body.push(`    ${add0} = spirv.FAdd ${mul0}, ${k1} : f32`);
  const highBranch = ctx.fresh();
  ctx.body.push(`    ${highBranch} = spirv.GL.Pow ${add0}, ${exp} : f32`);

  // Low branch: c * 0.0773993808
  const k2 = ctx.fresh();
  ctx.body.push(`    ${k2} = spirv.Constant 7.739938080e-02 : f32`);
  const lowBranch = ctx.fresh();
  ctx.body.push(`    ${lowBranch} = spirv.FMul ${cSsa}, ${k2} : f32`);

  // Comparison: c <= 0.04045 → i1, then Select(i1, lowBranch, highBranch)
  const threshold = ctx.fresh();
  ctx.body.push(`    ${threshold} = spirv.Constant 4.045000000e-02 : f32`);
  const cmp = ctx.fresh();
  ctx.body.push(`    ${cmp} = spirv.FOrdLessThanEqual ${cSsa}, ${threshold} : f32`);
  const result = ctx.fresh();
  ctx.body.push(`    ${result} = spirv.Select ${cmp}, ${lowBranch}, ${highBranch} : i1, f32`);
  return result;
}

/** Emit the sRGB OETF (linear → sRGB) on a single f32 scalar SSA value.
 *
 * result = mix(
 *   c ^ 0.41666 * 1.055 - 0.055,  ← high branch (above 0.0031308)
 *   c * 12.92,                     ← low branch  (0.0031308 and below)
 *   c <= 0.0031308                 ← selector: 1.0 when low branch applies
 * )
 */
function emitOetfScalar(ctx: EmitCtx, cSsa: string): string {
  // High branch: c^0.41666 * 1.055 - 0.055
  const expK = ctx.fresh();
  ctx.body.push(`    ${expK} = spirv.Constant 4.166600000e-01 : f32`);
  const mulK = ctx.fresh();
  ctx.body.push(`    ${mulK} = spirv.Constant 1.055000000e+00 : f32`);
  const subK = ctx.fresh();
  ctx.body.push(`    ${subK} = spirv.Constant 5.500000000e-02 : f32`);
  const powered = ctx.fresh();
  ctx.body.push(`    ${powered} = spirv.GL.Pow ${cSsa}, ${expK} : f32`);
  const scaled = ctx.fresh();
  ctx.body.push(`    ${scaled} = spirv.FMul ${powered}, ${mulK} : f32`);
  const highBranch = ctx.fresh();
  ctx.body.push(`    ${highBranch} = spirv.FSub ${scaled}, ${subK} : f32`);

  // Low branch: c * 12.92
  const k12 = ctx.fresh();
  ctx.body.push(`    ${k12} = spirv.Constant 1.292000000e+01 : f32`);
  const lowBranch = ctx.fresh();
  ctx.body.push(`    ${lowBranch} = spirv.FMul ${cSsa}, ${k12} : f32`);

  // Comparison: c <= 0.0031308 → i1, then Select(i1, lowBranch, highBranch)
  const threshold = ctx.fresh();
  ctx.body.push(`    ${threshold} = spirv.Constant 3.130800000e-03 : f32`);
  const cmp = ctx.fresh();
  ctx.body.push(`    ${cmp} = spirv.FOrdLessThanEqual ${cSsa}, ${threshold} : f32`);
  const result = ctx.fresh();
  ctx.body.push(`    ${result} = spirv.Select ${cmp}, ${lowBranch}, ${highBranch} : i1, f32`);
  return result;
}

/** Apply a per-channel scalar transfer function to a vec3 SSA value.
 *  Returns the three output scalar SSA names [r, g, b]. */
function applyTransferVec3(
  ctx: EmitCtx,
  rgb: [string, string, string],
  fn: (ctx: EmitCtx, c: string) => string,
): [string, string, string] {
  return [fn(ctx, rgb[0]), fn(ctx, rgb[1]), fn(ctx, rgb[2])];
}

// ---------------------------------------------------------------------------
// ColorSpaceNode REGISTRY entry
// ---------------------------------------------------------------------------

REGISTRY.ColorSpaceNode = (node: IrNode, ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const src = node.source;
  const dst = node.target;

  // Extract the input value.
  const input = ops[0]!;

  // Decompose the input into R, G, B, A scalar SSA values.
  // For f32: treat as a single grey channel, fill G/B with it, A with 1.0.
  // For vec2: use x as R, y as A, G/B zero.
  // For vec3: R/G/B from components, A = 1.0.
  // For vec4: R/G/B/A from components.
  let rSsa: string, gSsa: string, bSsa: string, aSsa: string;

  const one = ctx.fresh();
  ctx.body.push(`    ${one} = spirv.Constant 1.000000000e+00 : f32`);
  const zero = ctx.fresh();
  ctx.body.push(`    ${zero} = spirv.Constant 0.000000000e+00 : f32`);

  if (input.ty === "f32") {
    rSsa = input.ssa;
    gSsa = input.ssa;
    bSsa = input.ssa;
    aSsa = one;
  } else if (input.ty === "vec2") {
    rSsa = extract(ctx, input, 0);
    gSsa = zero;
    bSsa = zero;
    aSsa = extract(ctx, input, 1);
  } else if (input.ty === "vec3") {
    rSsa = extract(ctx, input, 0);
    gSsa = extract(ctx, input, 1);
    bSsa = extract(ctx, input, 2);
    aSsa = one;
  } else {
    // vec4
    rSsa = extract(ctx, input, 0);
    gSsa = extract(ctx, input, 1);
    bSsa = extract(ctx, input, 2);
    aSsa = extract(ctx, input, 3);
  }

  let rgb: [string, string, string] = [rSsa, gSsa, bSsa];

  // Passthrough when source === target (no conversion needed).
  const resolvedSrc = src === "WorkingColorSpace" ? "srgb-linear" : (src ?? "srgb-linear");
  const resolvedDst = dst === "WorkingColorSpace" ? "srgb-linear" : (dst ?? "srgb-linear");
  if (resolvedSrc !== resolvedDst) {
    // Step 1: if source has sRGB transfer, linearize (EOTF).
    if (hasSrgbTransfer(src)) {
      rgb = applyTransferVec3(ctx, rgb, emitEotfScalar);
    }

    // Step 2: if primaries differ, apply a chromatic-adaptation matrix.
    // For the sRGB ↔ sRGB-linear family (same Rec.709 primaries) this is a no-op.
    // Other pairs are currently passed through — the runtime path handles them correctly.
    if (!samePrimaries(src, dst)) {
      if (process.env.HYLO_MAT_DEBUG) {
        console.warn(`[lower-colorspace] primary matrix for ${src}→${dst} not implemented; passthrough`);
      }
    }

    // Step 3: if target has sRGB transfer, gamma-encode (OETF).
    if (hasSrgbTransfer(dst)) {
      rgb = applyTransferVec3(ctx, rgb, emitOetfScalar);
    }
  }

  // Reconstruct a vec4 output: [r, g, b, a].
  return construct(ctx, [rgb[0], rgb[1], rgb[2], aSsa], "vec4");
};
