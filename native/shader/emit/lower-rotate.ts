// M12 — RotateNode lowering for the general emitter.
//
// three.js RotateNode.setup() runs at WebGL build time (against a NodeBuilder) and is
// therefore invisible to capture-ir.ts — the probe confirms RotateNode arrives as a
// DISTINCT node type with two operands: [positionNode, rotationNode]. This module
// lowers it directly in SPIR-V, matching three.js's math exactly.
//
// Two cases, determined by ops[0].ty (the position type):
//
//   2D  ops[0]: vec2, ops[1]: f32
//     rotated = vec2(x*cos(a) - y*sin(a),  x*sin(a) + y*cos(a))
//     Uses spirv.GL.Cos / spirv.GL.Sin on the scalar angle, then four FMul + FSub/FAdd.
//
//   3D  ops[0]: vec3 (or vec4, padded), ops[1]: vec3 euler (rx, ry, rz)
//     Matches three.js source exactly: build Rx, Ry, Rz as mat4 column-vectors, then
//       (Rx × Ry × Rz) × vec4(pos, 1.0), take .xyz.
//     Column-major mat4 (GLSL/SPIR-V convention): each vec4 passed to mat4() is a column.
//
//     Rx: col0=(1,0,0,0)  col1=(0,c,-s,0)  col2=(0,s,c,0)  col3=(0,0,0,1)
//         where c=cos(rx), s=sin(rx); s negated is on col1[2] → y'=cy+sz, z'=-sy+cz
//
//     Ry: col0=(c,0,s,0)  col1=(0,1,0,0)  col2=(-s,0,c,0)  col3=(0,0,0,1)
//         where c=cos(ry), s=sin(ry)
//
//     Rz: col0=(c,s,0,0)  col1=(-s,c,0,0)  col2=(0,0,1,0)  col3=(0,0,0,1)
//         where c=cos(rz), s=sin(rz)
//
//     Result = (Rx×Ry×Rz × vec4(pos,1)).xyz
//
// Operand order: ops[0]=position, ops[1]=rotation (confirmed by probe).
//
// Registered node type: RotateNode

import {
  REGISTRY,
  MAT4_TY,
  type EmitCtx,
  type IrNode,
  type LoweredValue,
  extract,
  construct,
  broadcast,
  scalars,
} from "./lower.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Emit a single scalar spirv.GL.Sin / spirv.GL.Cos on a f32 SSA. */
function sinOf(ctx: EmitCtx, ssa: string): string {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.GL.Sin ${ssa} : f32`);
  return r;
}
function cosOf(ctx: EmitCtx, ssa: string): string {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.GL.Cos ${ssa} : f32`);
  return r;
}

/** Negate a scalar f32 SSA. */
function neg(ctx: EmitCtx, ssa: string): string {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FNegate ${ssa} : f32`);
  return r;
}

/** Build a mat4 from 4 column vec4 SSA names. */
function buildMat4(ctx: EmitCtx, cols: [string, string, string, string]): LoweredValue {
  const r = ctx.fresh();
  ctx.body.push(
    `    ${r} = spirv.CompositeConstruct ${cols.join(", ")} : ` +
    `(vector<4xf32>, vector<4xf32>, vector<4xf32>, vector<4xf32>) -> ${MAT4_TY}`,
  );
  return { ssa: r, ty: "mat4" };
}

/** Multiply two mat4 values (MatrixTimesMatrix). */
function mat4mul(ctx: EmitCtx, a: LoweredValue, b: LoweredValue): LoweredValue {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.MatrixTimesMatrix ${a.ssa}, ${b.ssa} : ${MAT4_TY}, ${MAT4_TY} -> ${MAT4_TY}`);
  return { ssa: r, ty: "mat4" };
}

/** Apply mat4 × vec4, return vec4. */
function mat4MulVec4(ctx: EmitCtx, mat: LoweredValue, v4: LoweredValue): LoweredValue {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.MatrixTimesVector ${mat.ssa}, ${v4.ssa} : ${MAT4_TY}, vector<4xf32> -> vector<4xf32>`);
  return { ssa: r, ty: "vec4" };
}

/** Scalar FMul. */
function fmul(ctx: EmitCtx, a: string, b: string): string {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FMul ${a}, ${b} : f32`);
  return r;
}

/** Scalar FSub. */
function fsub(ctx: EmitCtx, a: string, b: string): string {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FSub ${a}, ${b} : f32`);
  return r;
}

/** Scalar FAdd. */
function fadd(ctx: EmitCtx, a: string, b: string): string {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.FAdd ${a}, ${b} : f32`);
  return r;
}

/** Emit spirv.Constant 0.0 : f32, return SSA. */
function zero(ctx: EmitCtx): string {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.Constant 0.0 : f32`);
  return r;
}

/** Emit spirv.Constant 1.0 : f32, return SSA. */
function one(ctx: EmitCtx): string {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.Constant 1.0 : f32`);
  return r;
}

/** Construct a column vector<4xf32> from four scalar SSAs. */
function col4(ctx: EmitCtx, a: string, b: string, c: string, d: string): string {
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.CompositeConstruct ${a}, ${b}, ${c}, ${d} : (f32, f32, f32, f32) -> vector<4xf32>`);
  return r;
}

// ---------------------------------------------------------------------------
// 2D rotation: vec2 position × f32 angle
// ---------------------------------------------------------------------------
function lower2d(pos: LoweredValue, angle: LoweredValue, ctx: EmitCtx): LoweredValue {
  // Ensure scalar angle.
  const a = angle.ty === "f32" ? angle.ssa : extract(ctx, angle, 0);
  // cos and sin of angle.
  const c = cosOf(ctx, a);
  const s = sinOf(ctx, a);
  // Extract x, y components of position.
  const x = extract(ctx, broadcast(ctx, pos, "vec2"), 0);
  const y = extract(ctx, broadcast(ctx, pos, "vec2"), 1);
  // rx = x*cos - y*sin, ry = x*sin + y*cos
  const xc = fmul(ctx, x, c);
  const ys = fmul(ctx, y, s);
  const rx = fsub(ctx, xc, ys);
  const xs = fmul(ctx, x, s);
  const yc = fmul(ctx, y, c);
  const ry = fadd(ctx, xs, yc);
  return construct(ctx, [rx, ry], "vec2");
}

// ---------------------------------------------------------------------------
// 3D rotation: vec3 position × vec3 euler (rx, ry, rz)
//
// Matches three.js RotateNode.setup() exactly (column-major mat4).
//
// rotationXMatrix: (three.js argument order = columns, GLSL convention)
//   col0 = (1,    0,     0,    0)
//   col1 = (0,  cos(rx), -sin(rx), 0)    ← .negate() on sin → col1[2] = -s
//   col2 = (0,  sin(rx),  cos(rx), 0)
//   col3 = (0,    0,     0,    1)
//
// rotationYMatrix:
//   col0 = (cos(ry), 0, sin(ry), 0)
//   col1 = (0,       1, 0,       0)
//   col2 = (-sin(ry),0, cos(ry), 0)      ← .negate() on sin → col2[0] = -s
//   col3 = (0,       0, 0,       1)
//
// rotationZMatrix:
//   col0 = (cos(rz),  sin(rz), 0, 0)
//   col1 = (-sin(rz), cos(rz), 0, 0)     ← .negate() on sin → col1[0] = -s
//   col2 = (0,        0,       1, 0)
//   col3 = (0,        0,       0, 1)
//
// result = (Rx × Ry × Rz × vec4(pos, 1.0)).xyz
// ---------------------------------------------------------------------------
function lower3d(pos: LoweredValue, euler: LoweredValue, ctx: EmitCtx): LoweredValue {
  // Extract euler components (broadcast to vec3 first if needed).
  const eulerV = broadcast(ctx, euler, "vec3");
  const [ex, ey, ez] = scalars(ctx, eulerV);

  // --- Rx ---
  const cx = cosOf(ctx, ex!);
  const sx = sinOf(ctx, ex!);
  const negSx = neg(ctx, sx);
  const z0 = zero(ctx);
  const o0 = one(ctx);
  const rxCol0 = col4(ctx, o0, z0, z0, z0);
  const rxCol1 = col4(ctx, z0, cx, negSx, z0);
  const rxCol2 = col4(ctx, z0, sx, cx, z0);
  const rxCol3 = col4(ctx, z0, z0, z0, o0);
  const Rx = buildMat4(ctx, [rxCol0, rxCol1, rxCol2, rxCol3]);

  // --- Ry ---
  const cy = cosOf(ctx, ey!);
  const sy = sinOf(ctx, ey!);
  const negSy = neg(ctx, sy);
  const z1 = zero(ctx);
  const o1 = one(ctx);
  const ryCol0 = col4(ctx, cy, z1, sy, z1);
  const ryCol1 = col4(ctx, z1, o1, z1, z1);
  const ryCol2 = col4(ctx, negSy, z1, cy, z1);
  const ryCol3 = col4(ctx, z1, z1, z1, o1);
  const Ry = buildMat4(ctx, [ryCol0, ryCol1, ryCol2, ryCol3]);

  // --- Rz ---
  const cz = cosOf(ctx, ez!);
  const sz = sinOf(ctx, ez!);
  const negSz = neg(ctx, sz);
  const z2 = zero(ctx);
  const o2 = one(ctx);
  const rzCol0 = col4(ctx, cz, sz, z2, z2);
  const rzCol1 = col4(ctx, negSz, cz, z2, z2);
  const rzCol2 = col4(ctx, z2, z2, o2, z2);
  const rzCol3 = col4(ctx, z2, z2, z2, o2);
  const Rz = buildMat4(ctx, [rzCol0, rzCol1, rzCol2, rzCol3]);

  // Combined = Rx × Ry × Rz
  const RxRy = mat4mul(ctx, Rx, Ry);
  const RxRyRz = mat4mul(ctx, RxRy, Rz);

  // Promote pos to vec4 (homogeneous: w=1.0).
  const posV3 = broadcast(ctx, pos, "vec3");
  const [px, py, pz] = scalars(ctx, posV3);
  const wone = one(ctx);
  const posH = construct(ctx, [px!, py!, pz!, wone], "vec4");

  // Transform.
  const rotated4 = mat4MulVec4(ctx, RxRyRz, posH);

  // Extract .xyz.
  const rx = extract(ctx, rotated4, 0);
  const ry = extract(ctx, rotated4, 1);
  const rz2 = extract(ctx, rotated4, 2);
  return construct(ctx, [rx, ry, rz2], "vec3");
}

// ---------------------------------------------------------------------------
// Registry entry
// ---------------------------------------------------------------------------
REGISTRY.RotateNode = (
  _node: IrNode,
  ops: readonly LoweredValue[],
  ctx: EmitCtx,
): LoweredValue => {
  const pos = ops[0]!;
  const rot = ops[1]!;

  if (pos.ty === "vec2") {
    return lower2d(pos, rot, ctx);
  }
  // vec3 (or vec4) → 3D euler rotation.
  return lower3d(pos, rot, ctx);
};
