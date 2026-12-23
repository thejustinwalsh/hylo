// TSL primitive nodes — type constructors and math constants. Constructors build a value
// of a given type (vector / scalar cast / matrix); constants emit a fixed literal. Both
// are direct spirv-dialect emissions, verified at the harvested-node bar: emit → shim →
// SPIRV-Cross → assert the construction syntax (or the constant's value) survived the
// round-trip. Operands derive from uv so SPIRV-Cross can't fold the construction away.
//
// Out of this family: bool() (its GLSL round-trip is `!= 0.0`, not a `bool(` token —
// ambiguous to assert); EPSILON / INFINITY (formatting-fragile literals); mat constructors
// are forced into the output via MatrixTimesVector so the matrix can't be folded out.

export type PrimShape = "vec" | "cast" | "mat" | "const";

export interface PrimDef {
  readonly shape: PrimShape;
  /** vec/mat dimension. */
  readonly n?: 2 | 3 | 4;
  /** cast op (ConvertFToS / ConvertFToU) and its inverse for the float output. */
  readonly to?: string;
  readonly from?: string;
  /** const value. */
  readonly value?: number;
  /** the GLSL token the round-trip must contain. */
  readonly token: string;
}

export const PRIMITIVES: Record<string, PrimDef> = {
  vec2: { shape: "vec", n: 2, token: "vec2(" },
  vec3: { shape: "vec", n: 3, token: "vec3(" },
  int: { shape: "cast", to: "spirv.ConvertFToS", from: "spirv.ConvertSToF", token: "int(" },
  uint: { shape: "cast", to: "spirv.ConvertFToU", from: "spirv.ConvertUToF", token: "uint(" },
  mat2: { shape: "mat", n: 2, token: "mat2(" },
  mat3: { shape: "mat", n: 3, token: "mat3(" },
  mat4: { shape: "mat", n: 4, token: "mat4(" },
  PI: { shape: "const", value: Math.PI, token: "3.14159" },
  PI2: { shape: "const", value: Math.PI * 2, token: "6.28318" },
  TWO_PI: { shape: "const", value: Math.PI * 2, token: "6.28318" },
  HALF_PI: { shape: "const", value: Math.PI / 2, token: "1.5707" },
};

const COMPONENTS = ["%x", "%y", "%one", "%half"]; // uv.x, uv.y, 1.0, 0.5 — enough for vec4

function vecN(n: number): { lines: string[]; name: string } {
  const comps = COMPONENTS.slice(0, n);
  const ty = `vector<${n}xf32>`;
  const sig = `(${comps.map(() => "f32").join(", ")})`;
  return { lines: [`    %v = spirv.CompositeConstruct ${comps.join(", ")} : ${sig} -> ${ty}`], name: "%v" };
}

function body(def: PrimDef): string {
  switch (def.shape) {
    case "vec": {
      const v = vecN(def.n!);
      return `${v.lines.join("\n")}
    %r = spirv.CompositeExtract ${v.name}[0 : i32] : vector<${def.n}xf32>`;
    }
    case "cast":
      return `    %xi = ${def.to} %x : f32 to i32
    %r = ${def.from} %xi : i32 to f32`;
    case "mat": {
      const n = def.n!;
      const ty = `vector<${n}xf32>`;
      const mty = `!spirv.matrix<${n} x ${ty}>`;
      const v = vecN(n);
      const cols = Array.from({ length: n }, () => v.name);
      return `${v.lines.join("\n")}
    %m = spirv.CompositeConstruct ${cols.join(", ")} : (${cols.map(() => ty).join(", ")}) -> ${mty}
    %mv = spirv.MatrixTimesVector %m, ${v.name} : ${mty}, ${ty} -> ${ty}
    %r = spirv.CompositeExtract %mv[0 : i32] : ${ty}`;
    }
    case "const":
      // Multiply by uv so the constant survives as a literal coefficient (no fold to a result).
      return `    %k = spirv.Constant ${def.value!.toExponential(9)} : f32
    %r = spirv.FMul %k, %x : f32`;
  }
}

/** Emit a fragment-stage spirv.module for a primitive node, result splatted to fragColor. */
export function emitPrimitiveFragment(tsl: string): string {
  const def = PRIMITIVES[tsl];
  if (!def) throw new Error(`no primitive lowering for ${tsl}`);
  return `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
    %uv_addr = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>
    %i0 = spirv.Constant 0 : i32
    %i1 = spirv.Constant 1 : i32
    %xp = spirv.AccessChain %uv_addr[%i0] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>
    %x = spirv.Load "Input" %xp : f32
    %yp = spirv.AccessChain %uv_addr[%i1] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>
    %y = spirv.Load "Input" %yp : f32
    %one = spirv.Constant 1.0 : f32
    %half = spirv.Constant 5.000000e-01 : f32
${body(def)}
    %rgba = spirv.CompositeConstruct %r, %r, %r, %one : (f32, f32, f32, f32) -> vector<4xf32>
    %out_addr = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>
    spirv.Store "Output" %out_addr, %rgba : vector<4xf32>
    spirv.Return
  }
  spirv.EntryPoint "Fragment" @main, @vUv, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;
}
