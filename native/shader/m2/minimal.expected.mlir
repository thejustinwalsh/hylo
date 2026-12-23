spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
    %0 = spirv.Variable : !spirv.ptr<vector<3xf32>, Function>
    %vUv_addr = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>
    %cst0_i32 = spirv.Constant 0 : i32
    %1 = spirv.AccessChain %vUv_addr[%cst0_i32] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>
    %2 = spirv.Load "Input" %1 : f32
    %3 = spirv.CompositeConstruct %2, %2, %2 : (f32, f32, f32) -> vector<3xf32>
    %cst_vec_3xf32 = spirv.Constant dense<[1.000000e-01, 2.000000e-01, 0.899999976]> : vector<3xf32>
    %cst_vec_3xf32_0 = spirv.Constant dense<[1.000000e+00, 4.500000e-01, 1.000000e-01]> : vector<3xf32>
    %4 = spirv.GL.FMix %cst_vec_3xf32 : vector<3xf32>, %cst_vec_3xf32_0 : vector<3xf32>, %3 : vector<3xf32> -> vector<3xf32>
    spirv.Store "Function" %0, %4 : vector<3xf32>
    %5 = spirv.Load "Function" %0 : vector<3xf32>
    %6 = spirv.CompositeExtract %5[0 : i32] : vector<3xf32>
    %7 = spirv.CompositeExtract %5[1 : i32] : vector<3xf32>
    %8 = spirv.CompositeExtract %5[2 : i32] : vector<3xf32>
    %cst_f32 = spirv.Constant 1.000000e+00 : f32
    %9 = spirv.CompositeConstruct %6, %7, %8, %cst_f32 : (f32, f32, f32, f32) -> vector<4xf32>
    %fragColor_addr = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>
    spirv.Store "Output" %fragColor_addr, %9 : vector<4xf32>
    spirv.Return
  }
  spirv.EntryPoint "Fragment" @main, @vUv, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
