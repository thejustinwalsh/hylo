// M3 expansion lowerings — TSL builtins that have no single MLIR spirv-dialect op,
// expressed as an exact identity over primitives that DO exist. Scalar builtins
// (radians/degrees/trunc/step/smoothstep) and vector builtins (faceforward/refract).
//
// One expression tree per builtin is consumed by BOTH the MLIR lowering (lower()) and the
// TS evaluator (evalExpr()), so the formula cannot drift between what runs on the GPU and
// what we checked against the GLSL spec. The tree is typed: every node is scalar (`t:"s"`)
// or vec3 (`t:"v"`), so dot/VectorTimesScalar type-check at lowering time the same way they
// do in SPIR-V. The test proves evalExpr == the GLSL reference across a grid, and that
// lower() serializes to valid SPIR-V.
//
// atan2 is deliberately absent: a correct atan2 needs quadrant handling (branch cuts on
// the signs of x and y), not an exact closed-form over these primitives. It stays blocked
// (shaders using it keep the runtime path — invariant 1, additive, never mis-emitted).

export type Vec3 = readonly [number, number, number];
export type Val = number | Vec3;

/** A typed expression over scalar inputs (x, y, eta) and vec3 inputs (I, N, R). */
export type Expr =
  | { readonly t: "s"; readonly k: "in"; readonly name: "x" | "y" | "eta" }
  | { readonly t: "s"; readonly k: "const"; readonly v: number }
  | { readonly t: "s"; readonly k: "add" | "sub" | "mul" | "div" | "max"; readonly a: Expr; readonly b: Expr }
  | { readonly t: "s"; readonly k: "abs" | "floor" | "sign" | "sqrt"; readonly a: Expr }
  | { readonly t: "s"; readonly k: "clamp"; readonly a: Expr; readonly lo: Expr; readonly hi: Expr }
  | { readonly t: "s"; readonly k: "dot"; readonly a: Expr; readonly b: Expr } // vec·vec → scalar
  | { readonly t: "s"; readonly k: "ltsel"; readonly a: Expr; readonly b: Expr; readonly lt: Expr; readonly ge: Expr } // (a<b)?lt:ge
  | { readonly t: "v"; readonly k: "vin"; readonly name: "I" | "N" | "R" }
  | { readonly t: "v"; readonly k: "vsub"; readonly a: Expr; readonly b: Expr }
  | { readonly t: "v"; readonly k: "vmuls"; readonly v: Expr; readonly s: Expr }; // vec * scalar

const SX: Expr = { t: "s", k: "in", name: "x" };
const SY: Expr = { t: "s", k: "in", name: "y" };
const ETA: Expr = { t: "s", k: "in", name: "eta" };
const VI: Expr = { t: "v", k: "vin", name: "I" };
const VN: Expr = { t: "v", k: "vin", name: "N" };
const VR: Expr = { t: "v", k: "vin", name: "R" };
const c = (v: number): Expr => ({ t: "s", k: "const", v });
const add = (a: Expr, b: Expr): Expr => ({ t: "s", k: "add", a, b });
const sub = (a: Expr, b: Expr): Expr => ({ t: "s", k: "sub", a, b });
const mul = (a: Expr, b: Expr): Expr => ({ t: "s", k: "mul", a, b });
const div = (a: Expr, b: Expr): Expr => ({ t: "s", k: "div", a, b });
const maxs = (a: Expr, b: Expr): Expr => ({ t: "s", k: "max", a, b });
const sqrt = (a: Expr): Expr => ({ t: "s", k: "sqrt", a });
const abs = (a: Expr): Expr => ({ t: "s", k: "abs", a });
const floor = (a: Expr): Expr => ({ t: "s", k: "floor", a });
const sign = (a: Expr): Expr => ({ t: "s", k: "sign", a });
const clamp = (a: Expr, lo: Expr, hi: Expr): Expr => ({ t: "s", k: "clamp", a, lo, hi });
const dot = (a: Expr, b: Expr): Expr => ({ t: "s", k: "dot", a, b });
const ltsel = (a: Expr, b: Expr, lt: Expr, ge: Expr): Expr => ({ t: "s", k: "ltsel", a, b, lt, ge });
const vsub = (a: Expr, b: Expr): Expr => ({ t: "v", k: "vsub", a, b });
const vmuls = (v: Expr, s: Expr): Expr => ({ t: "v", k: "vmuls", v, s });

const PI = Math.PI;

export interface Env {
  readonly x?: number;
  readonly y?: number;
  readonly eta?: number;
  readonly I?: Vec3;
  readonly N?: Vec3;
  readonly R?: Vec3;
}

export interface Expansion {
  readonly result: "s" | "v";
  /** The identity, as one typed expression tree. */
  readonly expr: Expr;
  /** The GLSL builtin this identity reproduces — the reference the test grades against. */
  readonly ref: (env: Env) => Val;
  /** Input grid the identity is checked over (incl. negatives / total-internal-reflection). */
  readonly samples: readonly Env[];
}

const GRID = [-2.5, -1.0, -0.3, 0.0, 0.25, 0.5, 0.75, 1.0, 1.7, 3.2];
const scalarSamples1 = GRID.map((x) => ({ x, y: 0 }));
const scalarSamples2 = GRID.flatMap((x) => GRID.map((y) => ({ x, y })));

// A spread of incidence/normal/eta triples: dot signs both ways, and an eta that drives
// total internal reflection (k < 0 → refract returns 0).
const vecSamples: Env[] = [
  { I: [0.6, 0.0, -0.8], N: [0.0, 0.0, 1.0], R: [0.1, 0.2, 0.97], eta: 0.66 },
  { I: [-0.5, 0.5, -0.707], N: [0.0, 1.0, 0.0], R: [0.0, -1.0, 0.0], eta: 1.5 },
  { I: [0.3, -0.4, 0.866], N: [0.2, 0.2, 0.96], R: [-0.3, 0.4, -0.866], eta: 1.0 },
  { I: [0.9, 0.1, -0.42], N: [-0.1, 0.0, 0.99], R: [0.5, 0.5, 0.707], eta: 0.9 },
];

const dotV = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const negV = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];

export const EXPANSIONS: Record<string, Expansion> = {
  // radians(d) = d · π/180
  radians: { result: "s", expr: mul(SX, c(PI / 180)), ref: (e) => (e.x! * PI) / 180, samples: scalarSamples1 },
  // degrees(r) = r · 180/π
  degrees: { result: "s", expr: mul(SX, c(180 / PI)), ref: (e) => (e.x! * 180) / PI, samples: scalarSamples1 },
  // trunc(x) = sign(x)·floor(|x|)
  trunc: { result: "s", expr: mul(sign(SX), floor(abs(SX))), ref: (e) => Math.trunc(e.x!), samples: scalarSamples1 },
  // step(edge, x) = x < edge ? 0 : 1   (edge=x, x=y)
  step: { result: "s", expr: ltsel(SY, SX, c(0), c(1)), ref: (e) => (e.y! < e.x! ? 0 : 1), samples: scalarSamples2 },
  // smoothstep(0, 1, x): t = clamp(x,0,1); t·t·(3 − 2t)
  smoothstep: (() => {
    const t = clamp(SX, c(0), c(1));
    return {
      result: "s" as const,
      expr: mul(mul(t, t), sub(c(3), mul(c(2), t))),
      ref: (e: Env) => {
        const tt = Math.min(1, Math.max(0, e.x!));
        return tt * tt * (3 - 2 * tt);
      },
      samples: scalarSamples1,
    };
  })(),
  // faceforward(N, I, Nref) = dot(Nref, I) < 0 ? N : −N
  faceforward: {
    result: "v",
    expr: vmuls(VN, ltsel(dot(VR, VI), c(0), c(1), c(-1))),
    ref: (e) => (dotV(e.R!, e.I!) < 0 ? e.N! : negV(e.N!)),
    samples: vecSamples,
  },
  // pow2(x) = x * x
  pow2: { result: "s", expr: mul(SX, SX), ref: (e) => e.x! * e.x!, samples: scalarSamples1 },
  // pow3(x) = x * x * x
  pow3: { result: "s", expr: mul(mul(SX, SX), SX), ref: (e) => e.x! ** 3, samples: scalarSamples1 },
  // pow4(x) = (x * x) * (x * x)
  pow4: { result: "s", expr: mul(mul(SX, SX), mul(SX, SX)), ref: (e) => e.x! ** 4, samples: scalarSamples1 },
  // reciprocal(x) = 1 / x  — restricted to x > 0 (x=0 gives Infinity; close() fails on NaN diff)
  reciprocal: {
    result: "s",
    expr: div(c(1), SX),
    ref: (e) => 1 / e.x!,
    samples: [0.1, 0.25, 0.5, 0.75, 1.0, 1.7, 3.2].map((x) => ({ x })),
  },
  // oneMinus(x) = 1 - x
  oneMinus: { result: "s", expr: sub(c(1), SX), ref: (e) => 1 - e.x!, samples: scalarSamples1 },
  // negate(x) = 0 - x
  negate: { result: "s", expr: sub(c(0), SX), ref: (e) => -e.x!, samples: scalarSamples1 },
  // inverseSqrt(x) = 1 / sqrt(x)  — restricted to x > 0 (sqrt(x<0) is NaN; close() fails)
  inverseSqrt: {
    result: "s",
    expr: div(c(1), sqrt(SX)),
    ref: (e) => 1 / Math.sqrt(e.x!),
    samples: [0.1, 0.25, 0.5, 0.75, 1.0, 1.7, 3.2].map((x) => ({ x })),
  },
  // stepElement(edge, x) = x < edge ? 0 : 1  (element-wise scalar variant; edge=x, x=y)
  stepElement: { result: "s", expr: ltsel(SY, SX, c(0), c(1)), ref: (e) => (e.y! < e.x! ? 0 : 1), samples: scalarSamples2 },
  // smoothstepElement(0, 1, x): t = clamp(x,0,1); t·t·(3 − 2t)  (element-wise scalar variant)
  smoothstepElement: (() => {
    const t = clamp(SX, c(0), c(1));
    return {
      result: "s" as const,
      expr: mul(mul(t, t), sub(c(3), mul(c(2), t))),
      ref: (e: Env) => {
        const tt = Math.min(1, Math.max(0, e.x!));
        return tt * tt * (3 - 2 * tt);
      },
      samples: scalarSamples1,
    };
  })(),
  // mixElement(a, b, t) = a + (b − a)·t  (scalar mix; a=x, b=y, t=eta)
  mixElement: {
    result: "s",
    expr: add(SX, mul(sub(SY, SX), ETA)),
    ref: (e) => e.x! + (e.y! - e.x!) * e.eta!,
    samples: [
      { x: 0, y: 1, eta: 0 },
      { x: 0, y: 1, eta: 0.5 },
      { x: 0, y: 1, eta: 1 },
      { x: -1, y: 2, eta: 0.25 },
      { x: 0.3, y: 0.9, eta: 0.7 },
    ],
  },
  // lengthSq(I) = dot(I, I) = I.x²+I.y²+I.z²
  lengthSq: {
    result: "s",
    expr: dot(VI, VI),
    ref: (e) => { const v = e.I!; return v[0] * v[0] + v[1] * v[1] + v[2] * v[2]; },
    samples: vecSamples,
  },
  // refract(I, N, eta): k = 1 − eta²(1 − dot(N,I)²); k<0 ? 0 : eta·I − (eta·dot(N,I) + √k)·N
  refract: (() => {
    const ni = dot(VN, VI);
    const k = sub(c(1), mul(mul(ETA, ETA), sub(c(1), mul(ni, ni))));
    const coef = add(mul(ETA, ni), sqrt(maxs(k, c(0)))); // max(k,0) keeps √ real; mask zeroes k<0
    const diff = vsub(vmuls(VI, ETA), vmuls(VN, coef));
    return {
      result: "v" as const,
      expr: vmuls(diff, ltsel(k, c(0), c(0), c(1))), // (k<0)?0:1
      ref: (e: Env): Val => {
        const I = e.I!, N = e.N!, eta = e.eta!;
        const niv = dotV(N, I);
        const kv = 1 - eta * eta * (1 - niv * niv);
        if (kv < 0) return [0, 0, 0];
        const co = eta * niv + Math.sqrt(kv);
        return [eta * I[0] - co * N[0], eta * I[1] - co * N[1], eta * I[2] - co * N[2]];
      },
      samples: vecSamples,
    };
  })(),
};

// --- evaluator: the leg that checks formula correctness against the GLSL reference. ---

function evalExpr(e: Expr, env: Env): Val {
  switch (e.k) {
    case "in": return env[e.name]!;
    case "const": return e.v;
    case "add": return (evalExpr(e.a, env) as number) + (evalExpr(e.b, env) as number);
    case "sub": return (evalExpr(e.a, env) as number) - (evalExpr(e.b, env) as number);
    case "mul": return (evalExpr(e.a, env) as number) * (evalExpr(e.b, env) as number);
    case "div": return (evalExpr(e.a, env) as number) / (evalExpr(e.b, env) as number);
    case "max": return Math.max(evalExpr(e.a, env) as number, evalExpr(e.b, env) as number);
    case "abs": return Math.abs(evalExpr(e.a, env) as number);
    case "floor": return Math.floor(evalExpr(e.a, env) as number);
    case "sign": return Math.sign(evalExpr(e.a, env) as number);
    case "sqrt": return Math.sqrt(evalExpr(e.a, env) as number);
    case "clamp": return Math.min(evalExpr(e.hi, env) as number, Math.max(evalExpr(e.lo, env) as number, evalExpr(e.a, env) as number));
    case "dot": return dotV(evalExpr(e.a, env) as Vec3, evalExpr(e.b, env) as Vec3);
    case "ltsel": return (evalExpr(e.a, env) as number) < (evalExpr(e.b, env) as number) ? evalExpr(e.lt, env) : evalExpr(e.ge, env);
    case "vin": return env[e.name]!;
    case "vsub": {
      const a = evalExpr(e.a, env) as Vec3, b = evalExpr(e.b, env) as Vec3;
      return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    }
    case "vmuls": {
      const v = evalExpr(e.v, env) as Vec3, s = evalExpr(e.s, env) as number;
      return [v[0] * s, v[1] * s, v[2] * s];
    }
  }
}

export function evalExpansion(tsl: string, env: Env): Val {
  const exp = EXPANSIONS[tsl];
  if (!exp) throw new Error(`no expansion for ${tsl}`);
  return evalExpr(exp.expr, env);
}

export function glslReference(tsl: string, env: Env): Val {
  const exp = EXPANSIONS[tsl];
  if (!exp) throw new Error(`no expansion for ${tsl}`);
  return exp.ref(env);
}

// --- MLIR lowering: walk the same tree, emit SSA, return the result name + its type. ---

function flt(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`non-finite constant ${n}`);
  return n.toExponential(9);
}
function vec3Lit(v: Vec3): string {
  return `dense<[${v.map(flt).join(", ")}]>`;
}

interface Ctx {
  n: number;
  lines: string[];
  inputs: Map<string, string>; // input name → pre-bound SSA name
}
interface Low {
  name: string;
  ty: "f32" | "vector<3xf32>";
}

function lower(e: Expr, ctx: Ctx): Low {
  const fresh = () => `%e${ctx.n++}`;
  const sbin = (op: string, a: string, b: string): Low => {
    const r = fresh();
    ctx.lines.push(`    ${r} = ${op} ${a}, ${b} : f32`);
    return { name: r, ty: "f32" };
  };
  const sun = (op: string, a: string): Low => {
    const r = fresh();
    ctx.lines.push(`    ${r} = ${op} ${a} : f32`);
    return { name: r, ty: "f32" };
  };
  switch (e.k) {
    case "in": return { name: ctx.inputs.get(e.name)!, ty: "f32" };
    case "vin": return { name: ctx.inputs.get(e.name)!, ty: "vector<3xf32>" };
    case "const": {
      const r = fresh();
      ctx.lines.push(`    ${r} = spirv.Constant ${flt(e.v)} : f32`);
      return { name: r, ty: "f32" };
    }
    case "add": return sbin("spirv.FAdd", lower(e.a, ctx).name, lower(e.b, ctx).name);
    case "sub": return sbin("spirv.FSub", lower(e.a, ctx).name, lower(e.b, ctx).name);
    case "mul": return sbin("spirv.FMul", lower(e.a, ctx).name, lower(e.b, ctx).name);
    case "div": return sbin("spirv.FDiv", lower(e.a, ctx).name, lower(e.b, ctx).name);
    case "max": return sbin("spirv.GL.FMax", lower(e.a, ctx).name, lower(e.b, ctx).name);
    case "abs": return sun("spirv.GL.FAbs", lower(e.a, ctx).name);
    case "floor": return sun("spirv.GL.Floor", lower(e.a, ctx).name);
    case "sign": return sun("spirv.GL.FSign", lower(e.a, ctx).name);
    case "sqrt": return sun("spirv.GL.Sqrt", lower(e.a, ctx).name);
    case "clamp": {
      const a = lower(e.a, ctx).name, lo = lower(e.lo, ctx).name, hi = lower(e.hi, ctx).name;
      const r = fresh();
      ctx.lines.push(`    ${r} = spirv.GL.FClamp ${a}, ${lo}, ${hi} : f32`);
      return { name: r, ty: "f32" };
    }
    case "dot": {
      const a = lower(e.a, ctx).name, b = lower(e.b, ctx).name;
      const r = fresh();
      ctx.lines.push(`    ${r} = spirv.Dot ${a}, ${b} : vector<3xf32> -> f32`);
      return { name: r, ty: "f32" };
    }
    case "ltsel": {
      const a = lower(e.a, ctx).name, b = lower(e.b, ctx).name;
      const cnd = fresh();
      ctx.lines.push(`    ${cnd} = spirv.FOrdLessThan ${a}, ${b} : f32`);
      const lt = lower(e.lt, ctx).name, ge = lower(e.ge, ctx).name;
      const r = fresh();
      ctx.lines.push(`    ${r} = spirv.Select ${cnd}, ${lt}, ${ge} : i1, f32`);
      return { name: r, ty: "f32" };
    }
    case "vsub": {
      const a = lower(e.a, ctx).name, b = lower(e.b, ctx).name;
      const r = fresh();
      ctx.lines.push(`    ${r} = spirv.FSub ${a}, ${b} : vector<3xf32>`);
      return { name: r, ty: "vector<3xf32>" };
    }
    case "vmuls": {
      const v = lower(e.v, ctx).name, s = lower(e.s, ctx).name;
      const r = fresh();
      ctx.lines.push(`    ${r} = spirv.VectorTimesScalar ${v}, ${s} : (vector<3xf32>, f32) -> vector<3xf32>`);
      return { name: r, ty: "vector<3xf32>" };
    }
  }
}

// Probe values that materialize the inputs an expansion references (correctness is checked
// by evalExpr over the sample grid; the module only needs valid SPIR-V exercising the ops).
const PROBE: Record<string, Vec3 | number> = {
  eta: 0.66,
  I: [0.6, 0.0, -0.8],
  N: [0.0, 0.0, 1.0],
  R: [0.1, 0.2, 0.97],
};

function collectInputs(e: Expr, into: Set<string>): void {
  if (e.k === "in" || e.k === "vin") into.add(e.name);
  for (const key of ["a", "b", "lo", "hi", "lt", "ge", "v", "s"] as const) {
    const child = (e as Record<string, unknown>)[key];
    if (child && typeof child === "object" && "k" in (child as object)) collectInputs(child as Expr, into);
  }
}

/** Lower a builtin's expansion to a full fragment-stage spirv.module (text for the shim). */
export function emitExpansionFragment(tsl: string): string {
  const exp = EXPANSIONS[tsl];
  if (!exp) throw new Error(`no expansion for ${tsl}`);
  const used = new Set<string>();
  collectInputs(exp.expr, used);

  const ctx: Ctx = { n: 0, lines: [], inputs: new Map() };
  const pre: string[] = [];
  // x, y come from uv (real fragment inputs); eta and the vec3s are probe constants.
  if (used.has("x") || used.has("y")) {
    pre.push(`    %uv_addr = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>`);
    pre.push(`    %i0 = spirv.Constant 0 : i32`);
    pre.push(`    %i1 = spirv.Constant 1 : i32`);
    pre.push(`    %xp = spirv.AccessChain %uv_addr[%i0] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>`);
    pre.push(`    %xin = spirv.Load "Input" %xp : f32`);
    pre.push(`    %yp = spirv.AccessChain %uv_addr[%i1] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>`);
    pre.push(`    %yin = spirv.Load "Input" %yp : f32`);
    ctx.inputs.set("x", "%xin");
    ctx.inputs.set("y", "%yin");
  }
  for (const name of ["eta", "I", "N", "R"]) {
    if (!used.has(name)) continue;
    const ssa = `%in_${name}`;
    const val = PROBE[name];
    if (typeof val === "number") pre.push(`    ${ssa} = spirv.Constant ${flt(val)} : f32`);
    else pre.push(`    ${ssa} = spirv.Constant ${vec3Lit(val)} : vector<3xf32>`);
    ctx.inputs.set(name, ssa);
  }

  const res = lower(exp.expr, ctx);
  let toVec4: string;
  if (res.ty === "f32") {
    toVec4 = `    %rgba = spirv.CompositeConstruct ${res.name}, ${res.name}, ${res.name}, %one : (f32, f32, f32, f32) -> vector<4xf32>`;
  } else {
    toVec4 = `    %c0 = spirv.CompositeExtract ${res.name}[0 : i32] : vector<3xf32>
    %c1 = spirv.CompositeExtract ${res.name}[1 : i32] : vector<3xf32>
    %c2 = spirv.CompositeExtract ${res.name}[2 : i32] : vector<3xf32>
    %rgba = spirv.CompositeConstruct %c0, %c1, %c2, %one : (f32, f32, f32, f32) -> vector<4xf32>`;
  }

  return `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
${pre.join("\n")}
    %one = spirv.Constant 1.0 : f32
${ctx.lines.join("\n")}
${toVec4}
    %out_addr = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>
    spirv.Store "Output" %out_addr, %rgba : vector<4xf32>
    spirv.Return
  }
  spirv.EntryPoint "Fragment" @main, @vUv, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;
}
