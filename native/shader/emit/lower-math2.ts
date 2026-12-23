// M12 — compositional lowerings for dFdx/dFdy (derivatives) and the vector builtins
// faceforward and refract. Side-effect import, consistent with the lower-math.ts pattern.
//
// STEP 1 PROBE RESULTS:
//   spirv.DPdx / spirv.DPdy — NOT registered in this MLIR build (unknown custom op); skipped.
//   faceforward and refract ops (spirv.Dot, spirv.FOrdLessThan, spirv.Select,
//   spirv.VectorTimesScalar, spirv.FSub vec, spirv.GL.FMax, spirv.GL.Sqrt) — all parse cleanly.
//
// Registered (2):
//   faceforward(N, I, Nref)  dot(Nref,I) < 0 ? N : −N
//   refract(I, N, eta)       k = 1−η²(1−dot(N,I)²); (k<0?0:1) · (η·I − (η·dot(N,I)+√max(k,0))·N)
//
// Skipped (1):
//   dFdx / dFdy — spirv.DPdx / spirv.DPdy unknown to this MLIR shim; no serializable alternative.
//
// Operand order (probed from TSL graph walk):
//   faceforward: ops[0]=N, ops[1]=I, ops[2]=Nref  (GLSL spec order)
//   refract:     ops[0]=I, ops[1]=N, ops[2]=eta    (GLSL spec order)

import {
  MATH,
  mlirTy,
  constant,
  extract,
  type LoweredValue,
  type EmitCtx,
} from "./lower.ts";

// ---------------------------------------------------------------------------
// faceforward(N, I, Nref):
//   ni = dot(Nref, I)        — spirv.Dot
//   cond = ni < 0            — spirv.FOrdLessThan vs 0.0
//   sign = cond ? 1.0 : -1.0 — spirv.Select
//   result = N * sign        — spirv.VectorTimesScalar
//
// ops[0]=N (vec3), ops[1]=I (vec3), ops[2]=Nref (vec3)
// Mirrors the expansions.ts identity: vmuls(VN, ltsel(dot(VR, VI), c(0), c(1), c(-1)))
// ---------------------------------------------------------------------------
MATH.faceforward = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const N    = ops[0]!;   // vec3
  const I    = ops[1]!;   // vec3
  const Nref = ops[2]!;   // vec3
  const vecTy = mlirTy(N.ty);

  // ni = dot(Nref, I) : vector<3xf32> -> f32
  const ni = ctx.fresh();
  ctx.body.push(`    ${ni} = spirv.Dot ${Nref.ssa}, ${I.ssa} : ${vecTy} -> f32`);

  // zero constant for comparison
  const zero = constant(ctx, 0);

  // cond = ni < 0
  const cond = ctx.fresh();
  ctx.body.push(`    ${cond} = spirv.FOrdLessThan ${ni}, ${zero.ssa} : f32`);

  // sign = cond ? 1.0 : -1.0
  const one     = constant(ctx, 1);
  const negOne  = constant(ctx, -1);
  const sign = ctx.fresh();
  ctx.body.push(`    ${sign} = spirv.Select ${cond}, ${one.ssa}, ${negOne.ssa} : i1, f32`);

  // result = N * sign
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.VectorTimesScalar ${N.ssa}, ${sign} : (${vecTy}, f32) -> ${vecTy}`);

  return { ssa: r, ty: N.ty };
};

// ---------------------------------------------------------------------------
// refract(I, N, eta):
//   ni     = dot(N, I)                                 — spirv.Dot
//   ni2    = ni * ni                                   — spirv.FMul
//   one_ni2 = 1 − ni2                                  — spirv.FSub
//   eta2   = eta * eta                                 — spirv.FMul
//   eta2_term = eta2 * one_ni2                         — spirv.FMul
//   k      = 1 − eta2_term                             — spirv.FSub
//   kmax   = max(k, 0)                                 — spirv.GL.FMax
//   sqrtk  = sqrt(kmax)                                — spirv.GL.Sqrt
//   eta_ni = eta * ni                                  — spirv.FMul
//   coef   = eta_ni + sqrtk                            — spirv.FAdd
//   etaI   = I * eta                                   — spirv.VectorTimesScalar
//   coefN  = N * coef                                  — spirv.VectorTimesScalar
//   diff   = etaI − coefN                              — spirv.FSub (vector)
//   cond   = k < 0                                     — spirv.FOrdLessThan
//   mask   = cond ? 0.0 : 1.0                          — spirv.Select
//   result = diff * mask                               — spirv.VectorTimesScalar
//
// ops[0]=I (vec3), ops[1]=N (vec3), ops[2]=eta (f32)
// Mirrors the expansions.ts refract formula exactly.
// ---------------------------------------------------------------------------
MATH.refract = (ops: readonly LoweredValue[], ctx: EmitCtx): LoweredValue => {
  const I   = ops[0]!;   // vec3
  const N   = ops[1]!;   // vec3
  // eta is the (scalar) index-of-refraction ratio. When it arrives as a material uniform whose
  // static type wasn't resolvable it can lower as a vector; take its first component so the
  // scalar arithmetic below is well-typed.
  const eta = ops[2]!.ty === "f32" ? ops[2]! : ({ ssa: extract(ctx, ops[2]!, 0), ty: "f32" } as LoweredValue);
  const vecTy = mlirTy(N.ty);

  // ni = dot(N, I)
  const ni = ctx.fresh();
  ctx.body.push(`    ${ni} = spirv.Dot ${N.ssa}, ${I.ssa} : ${vecTy} -> f32`);

  // ni2 = ni * ni
  const ni2 = ctx.fresh();
  ctx.body.push(`    ${ni2} = spirv.FMul ${ni}, ${ni} : f32`);

  // one_ni2 = 1 − ni2
  const one = constant(ctx, 1);
  const one_ni2 = ctx.fresh();
  ctx.body.push(`    ${one_ni2} = spirv.FSub ${one.ssa}, ${ni2} : f32`);

  // eta2 = eta * eta
  const eta2 = ctx.fresh();
  ctx.body.push(`    ${eta2} = spirv.FMul ${eta.ssa}, ${eta.ssa} : f32`);

  // eta2_term = eta2 * one_ni2
  const eta2_term = ctx.fresh();
  ctx.body.push(`    ${eta2_term} = spirv.FMul ${eta2}, ${one_ni2} : f32`);

  // k = 1 − eta2_term
  const one2 = constant(ctx, 1);
  const k = ctx.fresh();
  ctx.body.push(`    ${k} = spirv.FSub ${one2.ssa}, ${eta2_term} : f32`);

  // kmax = max(k, 0)
  const zero = constant(ctx, 0);
  const kmax = ctx.fresh();
  ctx.body.push(`    ${kmax} = spirv.GL.FMax ${k}, ${zero.ssa} : f32`);

  // sqrtk = sqrt(kmax)
  const sqrtk = ctx.fresh();
  ctx.body.push(`    ${sqrtk} = spirv.GL.Sqrt ${kmax} : f32`);

  // eta_ni = eta * ni
  const eta_ni = ctx.fresh();
  ctx.body.push(`    ${eta_ni} = spirv.FMul ${eta.ssa}, ${ni} : f32`);

  // coef = eta_ni + sqrtk
  const coef = ctx.fresh();
  ctx.body.push(`    ${coef} = spirv.FAdd ${eta_ni}, ${sqrtk} : f32`);

  // etaI = I * eta
  const etaI = ctx.fresh();
  ctx.body.push(`    ${etaI} = spirv.VectorTimesScalar ${I.ssa}, ${eta.ssa} : (${vecTy}, f32) -> ${vecTy}`);

  // coefN = N * coef
  const coefN = ctx.fresh();
  ctx.body.push(`    ${coefN} = spirv.VectorTimesScalar ${N.ssa}, ${coef} : (${vecTy}, f32) -> ${vecTy}`);

  // diff = etaI − coefN
  const diff = ctx.fresh();
  ctx.body.push(`    ${diff} = spirv.FSub ${etaI}, ${coefN} : ${vecTy}`);

  // cond = k < 0  (total internal reflection guard)
  const zero2 = constant(ctx, 0);
  const cond = ctx.fresh();
  ctx.body.push(`    ${cond} = spirv.FOrdLessThan ${k}, ${zero2.ssa} : f32`);

  // mask = cond ? 0.0 : 1.0
  const zero3 = constant(ctx, 0);
  const one3  = constant(ctx, 1);
  const mask = ctx.fresh();
  ctx.body.push(`    ${mask} = spirv.Select ${cond}, ${zero3.ssa}, ${one3.ssa} : i1, f32`);

  // result = diff * mask
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.VectorTimesScalar ${diff}, ${mask} : (${vecTy}, f32) -> ${vecTy}`);

  return { ssa: r, ty: N.ty };
};
