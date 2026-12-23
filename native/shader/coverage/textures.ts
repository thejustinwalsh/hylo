// TSL texture-sample lowerings — the sampling family the harvest principle maps to a single
// ImageSampleImplicitLod pattern, varying only the image dimension and coordinate type.
// Each kind serializes to valid SPIR-V and round-trips through SPIRV-Cross to GLSL
// containing "texture(", confirming the ImageSampleImplicitLod → texture() lowering.
//
//   texture2D  → Dim2D  / vec2 coord  → GLSL `texture(tex, uv)`
//   textureCube → Cube  / vec3 coord  → GLSL `texture(tex, uvw)`
//   texture3D  → Dim3D  / vec3 coord  → GLSL `texture(tex, uvw)`
//
// Excluded from this family (different ops, not ImageSampleImplicitLod):
//   textureLoad / textureSize / textureStore / storageTexture

export interface TextureDef {
  readonly token: string;
  readonly kind: "texture2D" | "textureCube" | "texture3D";
}

export const TEXTURES: Record<string, TextureDef> = {
  texture:                  { token: "texture(", kind: "texture2D" },
  texture3D:                { token: "texture(", kind: "texture3D" },
  cubeTexture:              { token: "texture(", kind: "textureCube" },
  cubeTextureBase:          { token: "texture(", kind: "textureCube" },
  uniformTexture:           { token: "texture(", kind: "texture2D" },
  uniformCubeTexture:       { token: "texture(", kind: "textureCube" },
  viewportTexture:          { token: "texture(", kind: "texture2D" },
  viewportSharedTexture:    { token: "texture(", kind: "texture2D" },
  viewportMipTexture:       { token: "texture(", kind: "texture2D" },
  viewportOpaqueMipTexture: { token: "texture(", kind: "texture2D" },
  textureLevel:             { token: "texture(", kind: "texture2D" },
  textureBicubic:           { token: "texture(", kind: "texture2D" },
  textureBicubicLevel:      { token: "texture(", kind: "texture2D" },
  textureCubeUV:            { token: "texture(", kind: "textureCube" },
  normalMap:                { token: "texture(", kind: "texture2D" },
};

// Three concrete module templates — one per dimension/coord combination.
// The @tex GlobalVariable's image Dim must match the sample's DIM.

const TEXTURE_2D = `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
  spirv.GlobalVariable @tex bind(0, 0) : !spirv.ptr<!spirv.sampled_image<!spirv.image<f32, Dim2D, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>, UniformConstant>
  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
    %uvp = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>
    %uv = spirv.Load "Input" %uvp : vector<2xf32>
    %tp = spirv.mlir.addressof @tex : !spirv.ptr<!spirv.sampled_image<!spirv.image<f32, Dim2D, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>, UniformConstant>
    %s = spirv.Load "UniformConstant" %tp : !spirv.sampled_image<!spirv.image<f32, Dim2D, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>
    %c = spirv.ImageSampleImplicitLod %s, %uv : !spirv.sampled_image<!spirv.image<f32, Dim2D, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>, vector<2xf32> -> vector<4xf32>
    %o = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>
    spirv.Store "Output" %o, %c : vector<4xf32>
    spirv.Return
  }
  spirv.EntryPoint "Fragment" @main, @tex, @vUv, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;

const TEXTURE_CUBE = `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
  spirv.GlobalVariable @tex bind(0, 0) : !spirv.ptr<!spirv.sampled_image<!spirv.image<f32, Cube, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>, UniformConstant>
  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
    %uvp = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>
    %uv = spirv.Load "Input" %uvp : vector<2xf32>
    %z = spirv.CompositeExtract %uv[0 : i32] : vector<2xf32>
    %uv3 = spirv.CompositeConstruct %z, %z, %z : (f32, f32, f32) -> vector<3xf32>
    %tp = spirv.mlir.addressof @tex : !spirv.ptr<!spirv.sampled_image<!spirv.image<f32, Cube, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>, UniformConstant>
    %s = spirv.Load "UniformConstant" %tp : !spirv.sampled_image<!spirv.image<f32, Cube, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>
    %c = spirv.ImageSampleImplicitLod %s, %uv3 : !spirv.sampled_image<!spirv.image<f32, Cube, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>, vector<3xf32> -> vector<4xf32>
    %o = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>
    spirv.Store "Output" %o, %c : vector<4xf32>
    spirv.Return
  }
  spirv.EntryPoint "Fragment" @main, @tex, @vUv, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;

const TEXTURE_3D = `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
  spirv.GlobalVariable @tex bind(0, 0) : !spirv.ptr<!spirv.sampled_image<!spirv.image<f32, Dim3D, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>, UniformConstant>
  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
    %uvp = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>
    %uv = spirv.Load "Input" %uvp : vector<2xf32>
    %z = spirv.CompositeExtract %uv[0 : i32] : vector<2xf32>
    %uv3 = spirv.CompositeConstruct %z, %z, %z : (f32, f32, f32) -> vector<3xf32>
    %tp = spirv.mlir.addressof @tex : !spirv.ptr<!spirv.sampled_image<!spirv.image<f32, Dim3D, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>, UniformConstant>
    %s = spirv.Load "UniformConstant" %tp : !spirv.sampled_image<!spirv.image<f32, Dim3D, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>
    %c = spirv.ImageSampleImplicitLod %s, %uv3 : !spirv.sampled_image<!spirv.image<f32, Dim3D, NoDepth, NonArrayed, SingleSampled, NeedSampler, Unknown>>, vector<3xf32> -> vector<4xf32>
    %o = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>
    spirv.Store "Output" %o, %c : vector<4xf32>
    spirv.Return
  }
  spirv.EntryPoint "Fragment" @main, @tex, @vUv, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;

const MODULES: Record<TextureDef["kind"], string> = {
  texture2D:   TEXTURE_2D,
  textureCube: TEXTURE_CUBE,
  texture3D:   TEXTURE_3D,
};

/** Emit a fragment-stage spirv.module exercising one texture-sample kind. */
export function emitTextureFragment(name: string): string {
  const def = TEXTURES[name];
  if (!def) throw new Error(`no texture lowering for ${name}`);
  return MODULES[def.kind];
}
