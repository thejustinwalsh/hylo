// TSL operator lowerings — the comparison / logical / bitwise / shift / select operators,
// each a direct spirv-dialect op (unlike the math builtins these are operators, not
// GLSL.std.450 functions, so they need their own emit shapes and result-type handling).
//
// Verification is the harvested-node bar, not the expansion bar: there is no math identity
// to check — the op *is* the spirv op — so we emit it, serialize through the shim, round-
// trip via SPIRV-Cross, and assert the operator's GLSL token survived.
// Operands derive from uv so SPIRV-Cross can't constant-fold the op
// away and the token actually appears.
//
// Result types vary: float compares and logical ops yield bool (i1) → Select to {1,0} → f32;
// bitwise/shift yield i32 → ConvertSToF → f32; select yields the chosen f32 directly.

export type OpShape = "fcmp" | "logical" | "unary-logical" | "bitwise" | "shift" | "select";

export interface OperatorDef {
  /** The spirv-dialect op this TSL operator lowers to. */
  readonly spirv: string;
  readonly shape: OpShape;
  /** The GLSL token SPIRV-Cross emits for it — the differential's survival check. */
  readonly token: string;
}

// The value-lowerable operators. (subgroup* are compute-only GroupNonUniform ops, not
// fragment value-nodes; remap/remapClamp are composite expressions; both are out of this
// family — see run-node.ts CORE triage.)
export const OPERATORS: Record<string, OperatorDef> = {
  lessThan: { spirv: "spirv.FOrdLessThan", shape: "fcmp", token: "<" },
  lessThanEqual: { spirv: "spirv.FOrdLessThanEqual", shape: "fcmp", token: "<=" },
  greaterThan: { spirv: "spirv.FOrdGreaterThan", shape: "fcmp", token: ">" },
  greaterThanEqual: { spirv: "spirv.FOrdGreaterThanEqual", shape: "fcmp", token: ">=" },
  equal: { spirv: "spirv.FOrdEqual", shape: "fcmp", token: "==" },
  notEqual: { spirv: "spirv.FUnordNotEqual", shape: "fcmp", token: "!=" },
  and: { spirv: "spirv.LogicalAnd", shape: "logical", token: "&&" },
  or: { spirv: "spirv.LogicalOr", shape: "logical", token: "||" },
  not: { spirv: "spirv.LogicalNot", shape: "unary-logical", token: "!" },
  bitAnd: { spirv: "spirv.BitwiseAnd", shape: "bitwise", token: "&" },
  bitOr: { spirv: "spirv.BitwiseOr", shape: "bitwise", token: "|" },
  bitXor: { spirv: "spirv.BitwiseXor", shape: "bitwise", token: "^" },
  shiftLeft: { spirv: "spirv.ShiftLeftLogical", shape: "shift", token: "<<" },
  shiftRight: { spirv: "spirv.ShiftRightLogical", shape: "shift", token: ">>" },
  select: { spirv: "spirv.Select", shape: "select", token: "?" },
};

// uv-derived, non-constant operands: %x,%y floats in [0,1]; %xi,%yi ints in [0,8].
const PREAMBLE = `    %uv_addr = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>
    %i0 = spirv.Constant 0 : i32
    %i1 = spirv.Constant 1 : i32
    %xp = spirv.AccessChain %uv_addr[%i0] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>
    %x = spirv.Load "Input" %xp : f32
    %yp = spirv.AccessChain %uv_addr[%i1] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>
    %y = spirv.Load "Input" %yp : f32
    %one = spirv.Constant 1.0 : f32
    %zero = spirv.Constant 0.0 : f32
    %half = spirv.Constant 5.000000e-01 : f32
    %eight = spirv.Constant 8.0 : f32
    %x8 = spirv.FMul %x, %eight : f32
    %y8 = spirv.FMul %y, %eight : f32
    %xi = spirv.ConvertFToS %x8 : f32 to i32
    %yi = spirv.ConvertFToS %y8 : f32 to i32`;

function body(def: OperatorDef): string {
  switch (def.shape) {
    case "fcmp":
      return `    %c = ${def.spirv} %x, %y : f32
    %r = spirv.Select %c, %one, %zero : i1, f32`;
    case "logical":
      // Two distinct non-constant bools so neither operand folds.
      return `    %a = spirv.FOrdLessThan %x, %half : f32
    %b = spirv.FOrdGreaterThan %y, %half : f32
    %c = ${def.spirv} %a, %b : i1
    %r = spirv.Select %c, %one, %zero : i1, f32`;
    case "unary-logical":
      return `    %a = spirv.FOrdLessThan %x, %half : f32
    %c = ${def.spirv} %a : i1
    %r = spirv.Select %c, %one, %zero : i1, f32`;
    case "bitwise":
      return `    %ri = ${def.spirv} %xi, %yi : i32
    %r = spirv.ConvertSToF %ri : i32 to f32`;
    case "shift":
      return `    %ri = ${def.spirv} %xi, %yi : i32, i32
    %r = spirv.ConvertSToF %ri : i32 to f32`;
    case "select":
      return `    %c = spirv.FOrdLessThan %x, %y : f32
    %r = ${def.spirv} %c, %x, %y : i1, f32`;
  }
}

/** Emit a fragment-stage spirv.module exercising one operator, result splatted to fragColor. */
export function emitOperatorFragment(tsl: string): string {
  const def = OPERATORS[tsl];
  if (!def) throw new Error(`no operator lowering for ${tsl}`);
  return `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
${PREAMBLE}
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
