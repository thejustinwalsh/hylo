// M12 — the composer. Walks a captured IR DAG (capture-ir.ts) and drives the lowering
// registry (lower.ts) in dependency order — recursive + memoized, so each node lowers once
// and shared subexpressions are reused — then assembles the full fragment spirv.module:
// the collected input globals, the preamble loads, the body, and a store of the root value
// (padded to vec4) into fragColor.
//
// This is the general emitter: any captured TSL graph whose node types are all in the
// registry composes into one shader, replacing the hand-written per-graph emitters. A node
// type the registry doesn't cover throws — the gate keeps such shaders on the runtime path.
import type { IrGraph, IrNode } from "./capture-ir.ts";
import { type EmitCtx, type LoweredValue, type SpirvType, REGISTRY, broadcast, comps, mlirTy } from "./lower.ts";

// Nodes that pass their single operand's value (and type) straight through. Used by the hint
// pass to look through wrappers to the underlying uniform.
const TYPE_PASSTHROUGH = new Set(["VarNode", "VaryingNode", "SubBuild", "ContextNode", "StackNode", "AssignNode"]);

/**
 * Top-down type inference for lazy matrix uniforms. The camera/model transform matrices
 * (cameraViewMatrix, modelViewMatrix, cameraProjectionMatrix, modelWorldMatrix) materialize as
 * UniformNodes with NO static nodeType and NO value — three.js resolves their type only at build
 * time against a real NodeBuilder. Bottom-up lowering would default them to vec3 and break the
 * matrix ops that consume them. But their USE is unambiguous: a valueless, typeless uniform fed to
 * transformDirection or to a multiply is, semantically, a transform matrix — and every such lazy
 * matrix in the TSL corpus is a mat4 (the mat3 normal matrix carries its Matrix3 value, so it's
 * already typed). So we walk the graph, find those consumers, and pin their lazy-uniform operand
 * to mat4. The guard (no nodeType AND no value) is what keeps a valued scalar like `time` (value 0)
 * from being mistaken for a matrix.
 */
function inferHints(ir: IrGraph): Map<number, SpirvType> {
  const hint = new Map<number, SpirvType>();
  const deref = (id: number): IrNode | undefined => {
    const seen = new Set<number>();
    let n = ir.nodes.get(id);
    while (n && TYPE_PASSTHROUGH.has(n.type) && n.operands.length === 1 && !seen.has(n.id)) {
      seen.add(n.id);
      n = ir.nodes.get(n.operands[0]!);
    }
    return n;
  };
  const markMat4 = (id: number) => {
    const u = deref(id);
    if (u && u.type === "UniformNode" && u.nodeType === undefined && u.value === undefined) hint.set(u.id, "mat4");
  };
  for (const [, n] of ir.nodes) {
    if (n.type === "MathNode" && n.method === "transformDirection") n.operands.forEach(markMat4);
    if (n.type === "OperatorNode" && n.op === "*") n.operands.forEach(markMat4);
  }
  return hint;
}
// Family lowering modules register into the MATH/OP/REGISTRY maps as a side effect of import.
import "./lower-math.ts";
import "./lower-expansions.ts";
import "./lower-ops.ts";
import "./lower-logic.ts";
import "./lower-math2.ts";
import "./lower-bindings.ts";
import "./lower-index.ts";
import "./lower-textures.ts";
import "./lower-rotate.ts";
import "./lower-facing.ts";
import "./lower-colorspace.ts";
import "./lower-wrappers.ts";

export interface ComposeResult {
  readonly module: string;
  readonly rootType: SpirvType;
}

export function composeFragment(ir: IrGraph): ComposeResult {
  const globals: string[] = [];
  const preamble: string[] = [];
  const body: string[] = [];
  let counter = 0;
  let uniformBinding = 0;
  let attrLocation = 1; // location 0 is reserved for uv (uvInput)
  let uv: LoweredValue | null = null;

  const ctx: EmitCtx = {
    stage: "fragment",
    globals,
    preamble,
    body,
    fresh: () => `%v${counter++}`,
    uvInput: () => {
      if (uv) return uv;
      globals.push(`  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>`);
      preamble.push(`    %uv_addr = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>`);
      preamble.push(`    %uv_val = spirv.Load "Input" %uv_addr : vector<2xf32>`);
      uv = { ssa: "%uv_val", ty: "vec2" };
      return uv;
    },
    attrInput: (ty) => {
      // A typed vertex attribute interpolated into the fragment shader: a fresh Input variable at
      // the next location. The engine binds the matching vertex output; here we declare + load it.
      const loc = attrLocation++;
      const t = mlirTy(ty);
      const name = `@vAttr${loc}`;
      globals.push(`  spirv.GlobalVariable ${name} {location = ${loc} : i32} : !spirv.ptr<${t}, Input>`);
      const addr = ctx.fresh();
      const val = ctx.fresh();
      preamble.push(`    ${addr} = spirv.mlir.addressof ${name} : !spirv.ptr<${t}, Input>`);
      preamble.push(`    ${val} = spirv.Load "Input" ${addr} : ${t}`);
      return { ssa: val, ty };
    },
    uniform: (ty) => {
      // Each uniform is its own single-member Uniform block. They share descriptor SET 3 (SDL3's
      // GPU model puts fragment uniform buffers there; textures live at set 2, see lower-textures)
      // and take an incrementing BINDING within it. The engine binds the value at runtime; here we
      // declare + load it (a fresh SSA per use is fine — loads from the same binding deduplicate).
      const b = uniformBinding++;
      const t = mlirTy(ty);
      const name = `@ubo${b}`;
      // A matrix member needs ColMajor + MatrixStride decorations to be a valid uniform block.
      const member = ty === "mat4" || ty === "mat3" ? `${t} [0, ColMajor, MatrixStride = 16]` : `${t} [0]`;
      const ptr = `!spirv.ptr<!spirv.struct<(${member})>, Uniform>`;
      globals.push(`  spirv.GlobalVariable ${name} bind(3, ${b}) : ${ptr}`);
      const addr = ctx.fresh();
      const idx = ctx.fresh();
      const memberPtr = ctx.fresh();
      const val = ctx.fresh();
      body.push(`    ${addr} = spirv.mlir.addressof ${name} : ${ptr}`);
      body.push(`    ${idx} = spirv.Constant 0 : i32`);
      body.push(`    ${memberPtr} = spirv.AccessChain ${addr}[${idx}] : ${ptr}, i32 -> !spirv.ptr<${t}, Uniform>`);
      body.push(`    ${val} = spirv.Load "Uniform" ${memberPtr} : ${t}`);
      return { ssa: val, ty };
    },
  };

  const hints = inferHints(ir);
  const memo = new Map<number, LoweredValue>();
  const lower = (id: number): LoweredValue => {
    const cached = memo.get(id);
    if (cached) return cached;
    const node = ir.nodes.get(id);
    if (!node) throw new Error(`IR missing node #${id}`);
    const ops = node.operands.map(lower);
    const lowering = REGISTRY[node.type];
    if (!lowering) throw new Error(`no lowering registered for node type '${node.type}' (#${id})`);
    // A lazy matrix uniform with no static type gets its inferred type here (see inferHints).
    const hinted = hints.has(id) && node.nodeType === undefined ? { ...node, nodeType: hints.get(id)! } : node;
    const result = lowering(hinted as IrNode, ops, ctx);
    memo.set(id, result);
    return result;
  };

  const root = lower(ir.rootId);

  // The fragment output is vec4; pad/convert the root value to four components.
  const rgba = padToVec4(ctx, root);

  // SPIR-V v1.0 requires every Input/Output interface variable in the EntryPoint. Collect them
  // from the declared globals (families declare their own inputs — FragCoord, vertex color, …)
  // so the interface list stays correct no matter which lowerings ran. Uniforms are not interface
  // variables in v1.0 and are excluded.
  const iface = globals
    .filter((g) => /,\s*(Input|Output)>/.test(g))
    .map((g) => g.match(/@(\w+)/)?.[1])
    .filter((n): n is string => !!n)
    .map((n) => `@${n}`);
  const entryIface = ["@fragColor", ...iface].join(", ");

  const module = `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
${globals.join("\n")}
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
${preamble.join("\n")}
${body.join("\n")}
    %out_addr = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>
    spirv.Store "Output" %out_addr, ${rgba.ssa} : vector<4xf32>
    spirv.Return
  }
  spirv.EntryPoint "Fragment" @main, ${entryIface}
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;
  return { module, rootType: root.ty };
}

/** Widen the root value to vec4 (pad missing components with 1.0, the conventional alpha). */
function padToVec4(ctx: EmitCtx, v: LoweredValue): LoweredValue {
  if (v.ty === "vec4") return v;
  const have = comps(v.ty);
  const parts: string[] = [];
  if (v.ty === "f32") {
    parts.push(v.ssa);
  } else {
    for (let i = 0; i < have; i++) {
      const e = ctx.fresh();
      ctx.body.push(`    ${e} = spirv.CompositeExtract ${v.ssa}[${i} : i32] : ${mlirTy(v.ty)}`);
      parts.push(e);
    }
  }
  const one = ctx.fresh();
  ctx.body.push(`    ${one} = spirv.Constant 1.0 : f32`);
  while (parts.length < 4) parts.push(one);
  const r = ctx.fresh();
  ctx.body.push(`    ${r} = spirv.CompositeConstruct ${parts.join(", ")} : (f32, f32, f32, f32) -> vector<4xf32>`);
  return { ssa: r, ty: "vec4" };
}

// re-export so callers can broadcast in tests
export { broadcast };
