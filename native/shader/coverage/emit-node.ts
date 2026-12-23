// Table-driven node emitter: given an op entry from node-ops.json, emit a minimal
// fragment-stage spirv.module exercising that op. Three body shapes, all grounded
// from real deserialized ops:
//   scalar  %r = <op> <f32 operands> : f32
//   vector  %r = <op> <vec3 operands> : vector<3xf32>
//   reduce  %r = <op> <vec3 operands> : vector<3xf32>[, vector<3xf32>...] -> f32
// Each body computes %rgba (a vec4); wrapModule supplies the I/O + store + entry.
import nodeOps from "./node-ops.json" with { type: "json" };

export interface OpEntry {
  op: string;
  arity: number;
  shape: "scalar" | "vector" | "reduce";
  harvested: boolean;
}

export const OPS: Record<string, OpEntry> = (nodeOps as { ops: Record<string, OpEntry> }).ops;

// Loads uv.x->%x, uv.y->%y and the constants %lo=0, %hi=1, %one=1 available to bodies.
const PREAMBLE = `    %uv_addr = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>
    %i0 = spirv.Constant 0 : i32
    %i1 = spirv.Constant 1 : i32
    %xp = spirv.AccessChain %uv_addr[%i0] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>
    %x = spirv.Load "Input" %xp : f32
    %yp = spirv.AccessChain %uv_addr[%i1] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>
    %y = spirv.Load "Input" %yp : f32
    %lo = spirv.Constant 0.0 : f32
    %hi = spirv.Constant 1.0 : f32
    %one = spirv.Constant 1.0 : f32`;

const VEC3 = `    %va = spirv.CompositeConstruct %x, %y, %lo : (f32, f32, f32) -> vector<3xf32>
    %vb = spirv.Constant dense<[5.000000e-01, 5.000000e-01, 5.000000e-01]> : vector<3xf32>
    %vc = spirv.Constant dense<[2.500000e-01, 2.500000e-01, 2.500000e-01]> : vector<3xf32>`;

// Wrap a main body (which must define %rgba : vector<4xf32>) into a full module.
function wrapModule(body: string): string {
  return `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
${PREAMBLE}
${body}
    %out_addr = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>
    spirv.Store "Output" %out_addr, %rgba : vector<4xf32>
    spirv.Return
  }
  spirv.EntryPoint "Fragment" @main, @vUv, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;
}

const splat4 = "%rgba = spirv.CompositeConstruct %r, %r, %r, %one : (f32, f32, f32, f32) -> vector<4xf32>";

function scalarBody(e: OpEntry): string {
  const operands = e.arity === 1 ? ["%x"] : e.arity === 2 ? ["%x", "%y"] : ["%x", "%lo", "%hi"];
  return `    %r = ${e.op} ${operands.join(", ")} : f32\n    ${splat4}`;
}

function vectorBody(e: OpEntry): string {
  const operands = e.arity === 1 ? ["%va"] : e.arity === 2 ? ["%va", "%vb"] : ["%va", "%vb", "%vc"];
  return `${VEC3}
    %r = ${e.op} ${operands.join(", ")} : vector<3xf32>
    %r0 = spirv.CompositeExtract %r[0 : i32] : vector<3xf32>
    %r1 = spirv.CompositeExtract %r[1 : i32] : vector<3xf32>
    %r2 = spirv.CompositeExtract %r[2 : i32] : vector<3xf32>
    %rgba = spirv.CompositeConstruct %r0, %r1, %r2, %one : (f32, f32, f32, f32) -> vector<4xf32>`;
}

function reduceBody(e: OpEntry): string {
  const operands = e.arity === 1 ? ["%va"] : ["%va", "%vb"];
  // spirv.Dot lists one operand type; GL.* reduce ops list one type per operand.
  const typeAnno = e.op === "spirv.Dot"
    ? "vector<3xf32> -> f32"
    : `${operands.map(() => "vector<3xf32>").join(", ")} -> f32`;
  return `${VEC3}
    %r = ${e.op} ${operands.join(", ")} : ${typeAnno}
    ${splat4}`;
}

/** Emit a fragment for any harvested op shape, or null if the shape is unsupported. */
export function emitNodeFragment(entry: OpEntry): string | null {
  if (entry.shape === "scalar") return wrapModule(scalarBody(entry));
  if (entry.shape === "vector") return wrapModule(vectorBody(entry));
  if (entry.shape === "reduce") return wrapModule(reduceBody(entry));
  return null;
}

/** Back-compat for the scalar-only first batch. */
export function emitScalarNodeFragment(entry: OpEntry): string {
  return wrapModule(scalarBody(entry));
}
