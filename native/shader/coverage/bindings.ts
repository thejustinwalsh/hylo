// The I/O binding model — how a TSL engine-input node becomes a SPIR-V global variable.
// Unlike the arithmetic families this is NOT one-op-per-node; it is a small FIXED TABLE of
// binding primitives, each with one SPIR-V I/O pattern, and the ~76 accessor/channel nodes
// all reduce onto it. So the model is hand-designed once (this file) and applied by script
// (verify-bindings.ts classifies every node against it) — the harvest principle for I/O.
//
//   attribute / varying → Input var + Location decoration   → GLSL `layout(location=N) in T`
//   uniform             → Uniform struct + binding/set       → GLSL `uniform`
//   builtin             → BuiltIn decoration (e.g. FragCoord) → GLSL `gl_FragCoord`
//
// Each pattern is proven by a committed differential (bindings.test.ts). A node is coverable
// when it decomposes entirely into these primitives + already-verified ops + structural
// composition. Textures (sampled-image types) and storage buffers are a separate family —
// classified here as null (not yet covered), kept honest.

export type BindingKind = "attribute" | "varying" | "uniform" | "builtin";

/** The GLSL tokens SPIRV-Cross emits for each binding pattern — the differential's check. */
export const BINDING_TOKENS: Record<BindingKind, string[]> = {
  attribute: ["in "],
  varying: ["in "],
  uniform: ["uniform"],
  builtin: ["gl_FragCoord"],
};

// three.js input/channel node classes → binding primitive. The fixed table: the only place
// I/O semantics are decided. (UniformGroupNode/ModelNode are uniform groupings; ScreenNode
// resolves to FragCoord-derived built-ins.) Texture/storage/index classes map to null —
// their own families, deliberately not claimed here.
export const NODE_CLASS_TO_BINDING: Record<string, BindingKind | null> = {
  AttributeNode: "attribute",
  VertexColorNode: "attribute",
  VaryingNode: "varying",
  UniformNode: "uniform",
  UniformGroupNode: "uniform",
  ModelNode: "uniform",
  PropertyNode: "uniform",
  ScreenNode: "builtin",
  ViewportDepthNode: "builtin",
  // Texture family + storage + instancing/index — separate milestones, not covered here.
  TextureNode: null,
  CubeTextureNode: null,
  Texture3DNode: null,
  TextureSizeNode: null,
  StorageTextureNode: null,
  ViewportTextureNode: null,
  ViewportDepthTextureNode: null,
  ViewportSharedTextureNode: null,
  NormalMapNode: null,
  StorageBufferNode: null,
  BufferNode: null,
  IndexNode: null,
  InstanceNode: null,
  InstancedMeshNode: null,
  BatchNode: null,
};

/** Classify a three.js node class as a binding primitive, or null if not one / not covered. */
export function classifyBinding(nodeClass: string): BindingKind | null {
  return NODE_CLASS_TO_BINDING[nodeClass] ?? null;
}

/** True if a node class is a known binding primitive (covered kind), false otherwise. */
export function isCoveredBinding(nodeClass: string): boolean {
  return nodeClass in NODE_CLASS_TO_BINDING && NODE_CLASS_TO_BINDING[nodeClass] !== null;
}

const HEAD = `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {`;
const OUT_DECL = `  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>`;
const STORE_RET = (val: string) => `    %oa = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>
    spirv.Store "Output" %oa, ${val} : vector<4xf32>
    spirv.Return
  }`;

/** Emit a fragment exercising one binding pattern — declare the input, read it, output it. */
export function emitBindingFragment(kind: BindingKind): string {
  switch (kind) {
    case "attribute":
    case "varying":
      return `${HEAD}
  spirv.GlobalVariable @vIn {location = 1 : i32} : !spirv.ptr<vector<4xf32>, Input>
${OUT_DECL}
  spirv.func @main() "None" {
    %a = spirv.mlir.addressof @vIn : !spirv.ptr<vector<4xf32>, Input>
    %v = spirv.Load "Input" %a : vector<4xf32>
${STORE_RET("%v")}
  spirv.EntryPoint "Fragment" @main, @vIn, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;
    case "uniform":
      return `${HEAD}
  spirv.GlobalVariable @ubo bind(0, 0) : !spirv.ptr<!spirv.struct<(vector<4xf32> [0])>, Uniform>
${OUT_DECL}
  spirv.func @main() "None" {
    %a = spirv.mlir.addressof @ubo : !spirv.ptr<!spirv.struct<(vector<4xf32> [0])>, Uniform>
    %i0 = spirv.Constant 0 : i32
    %p = spirv.AccessChain %a[%i0] : !spirv.ptr<!spirv.struct<(vector<4xf32> [0])>, Uniform>, i32 -> !spirv.ptr<vector<4xf32>, Uniform>
    %v = spirv.Load "Uniform" %p : vector<4xf32>
${STORE_RET("%v")}
  spirv.EntryPoint "Fragment" @main, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;
    case "builtin":
      return `${HEAD}
  spirv.GlobalVariable @fc built_in("FragCoord") : !spirv.ptr<vector<4xf32>, Input>
${OUT_DECL}
  spirv.func @main() "None" {
    %a = spirv.mlir.addressof @fc : !spirv.ptr<vector<4xf32>, Input>
    %v = spirv.Load "Input" %a : vector<4xf32>
${STORE_RET("%v")}
  spirv.EntryPoint "Fragment" @main, @fc, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;
  }
}
