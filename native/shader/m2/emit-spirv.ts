// M2 emitter: lower the example TSL node subset to spirv-dialect MLIR text.
//
// Subset: mix(color(A), color(B), uv().x) -> vec4(rgb, 1.0) written to fragColor.
// This is the smallest real node->spirv lowering (color/float/vec4/mix/uv); it
// targets the known-good structure derived from glslang (native/shader/m2/
// minimal.expected.mlir). Broader node coverage is the M3 fan-out; here we prove
// the mapping pattern on the example, verified against the Route 1 oracle.

export type Vec3 = readonly [number, number, number];

export interface MixGradientFragment {
  /** color() A — the t=0 end of the gradient. */
  readonly colorA: Vec3;
  /** color() B — the t=1 end of the gradient. */
  readonly colorB: Vec3;
}

/** MLIR float literal: always carries a decimal point so the parser reads it as f32. */
function flt(n: number): string {
  return Number.isInteger(n) ? `${n}.0` : `${n}`;
}

function vec3Literal(v: Vec3): string {
  return `dense<[${flt(v[0])}, ${flt(v[1])}, ${flt(v[2])}]>`;
}

/**
 * Emit a fragment-stage spirv.module computing mix(colorA, colorB, uv().x) and
 * writing vec4(result, 1.0) to fragColor. Returns spirv-dialect MLIR text ready for
 * the C-ABI serialize bridge.
 */
export function emitFragmentSpirv(graph: MixGradientFragment): string {
  return `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
    %uv_addr = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>
    %c0 = spirv.Constant 0 : i32
    %uvx_ptr = spirv.AccessChain %uv_addr[%c0] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>
    %t = spirv.Load "Input" %uvx_ptr : f32
    %tv = spirv.CompositeConstruct %t, %t, %t : (f32, f32, f32) -> vector<3xf32>
    %a = spirv.Constant ${vec3Literal(graph.colorA)} : vector<3xf32>
    %b = spirv.Constant ${vec3Literal(graph.colorB)} : vector<3xf32>
    %mixed = spirv.GL.FMix %a : vector<3xf32>, %b : vector<3xf32>, %tv : vector<3xf32> -> vector<3xf32>
    %r = spirv.CompositeExtract %mixed[0 : i32] : vector<3xf32>
    %g = spirv.CompositeExtract %mixed[1 : i32] : vector<3xf32>
    %bl = spirv.CompositeExtract %mixed[2 : i32] : vector<3xf32>
    %one = spirv.Constant 1.0 : f32
    %rgba = spirv.CompositeConstruct %r, %g, %bl, %one : (f32, f32, f32, f32) -> vector<4xf32>
    %out_addr = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>
    spirv.Store "Output" %out_addr, %rgba : vector<4xf32>
    spirv.Return
  }
  spirv.EntryPoint "Fragment" @main, @vUv, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;
}
