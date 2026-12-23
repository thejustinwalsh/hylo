// Mechanically harvest the TSL→SPIR-V op mapping for the regular node surface — no
// LLM. For each builtin/operator we emit a tiny GLSL probe whose only distinctive op
// is the one we want, compile it with glslang, deserialize the SPIR-V with
// mlir-translate, and read back the exact spirv op + record its arity/shape. The
// result is node-ops.json: the dispatch table the table-driven emitter (emit-node.ts)
// lowers from.
//
//   bun harvest.ts <node-ops.json output>
//
// Authoritative oracle: glslang (GLSL builtin -> GLSL.std.450 / core SPIR-V) +
// mlir-translate (SPIR-V -> spirv dialect). Adding a node = adding a probe row.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LLVM = process.env.HYLO_LLVM_PREFIX ?? "/opt/homebrew/opt/llvm";

// shape: "scalar" = float ops (operands+result f32); "vector" = vec3 in/out;
// "reduce" = vec3 in, f32 out. arity = operand count.
type Shape = "scalar" | "vector" | "reduce";
interface Probe {
  tsl: string;
  arity: number;
  shape: Shape;
  expr: string; // GLSL expression assigned to `o` (a vec4)
}
interface OpEntry {
  op: string;
  arity: number;
  shape: Shape;
  harvested: boolean; // false = curated from the GLSL.std.450 spec (deserializer gap)
}

const UNARY = [
  "radians", "degrees", "sin", "cos", "tan", "asin", "acos", "atan", "sinh", "cosh",
  "tanh", "asinh", "acosh", "atanh", "exp", "log", "exp2", "log2", "sqrt",
  "inversesqrt", "abs", "sign", "floor", "ceil", "fract", "round", "trunc",
];
const BINARY = ["pow", "mod", "min", "max", "step"];
const ARITH = ["add:+", "sub:-", "mul:*", "div:/"];

const probes: Probe[] = [
  ...UNARY.map((tsl): Probe => ({ tsl, arity: 1, shape: "scalar", expr: `vec4(vec3(${tsl}(u)), 1.0)` })),
  ...BINARY.map((tsl): Probe => ({ tsl, arity: 2, shape: "scalar", expr: `vec4(vec3(${tsl}(u, v)), 1.0)` })),
  ...ARITH.map((e): Probe => {
    const [tsl, glop] = e.split(":");
    return { tsl: tsl!, arity: 2, shape: "scalar", expr: `vec4(vec3(u ${glop} v), 1.0)` };
  }),
  { tsl: "atan2", arity: 2, shape: "scalar", expr: "vec4(vec3(atan(u, v)), 1.0)" },
  { tsl: "clamp", arity: 3, shape: "scalar", expr: "vec4(vec3(clamp(u, 0.0, 1.0)), 1.0)" },
  { tsl: "saturate", arity: 3, shape: "scalar", expr: "vec4(vec3(clamp(u, 0.0, 1.0)), 1.0)" },
  { tsl: "smoothstep", arity: 3, shape: "scalar", expr: "vec4(vec3(smoothstep(0.0, 1.0, u)), 1.0)" },
  { tsl: "mix", arity: 3, shape: "vector", expr: "vec4(mix(va, vb, u), 1.0)" },
  { tsl: "normalize", arity: 1, shape: "vector", expr: "vec4(normalize(va), 1.0)" },
  { tsl: "reflect", arity: 2, shape: "vector", expr: "vec4(reflect(va, vb), 1.0)" },
  { tsl: "refract", arity: 3, shape: "vector", expr: "vec4(refract(va, vb, u), 1.0)" },
  { tsl: "cross", arity: 2, shape: "vector", expr: "vec4(cross(va, vb), 1.0)" },
  { tsl: "faceforward", arity: 3, shape: "vector", expr: "vec4(faceforward(va, vb, vc), 1.0)" },
  { tsl: "length", arity: 1, shape: "reduce", expr: "vec4(vec3(length(va)), 1.0)" },
  { tsl: "distance", arity: 2, shape: "reduce", expr: "vec4(vec3(distance(va, vb)), 1.0)" },
  { tsl: "dot", arity: 2, shape: "reduce", expr: "vec4(vec3(dot(va, vb)), 1.0)" },
];

// These GLSL builtins have NO single MLIR spirv-dialect op (the parser rejects
// spirv.GL.Radians/Degrees/Trunc/Step/Atan2/SmoothStep/Refract/FaceForward — they
// aren't implemented in the dialect, which is also why the deserializer choked).
// They need EXPANSION lowerings (radians(x)=x*pi/180; step=FOrdLessThan+Select;
// atan2 via GL.Atan; smoothstep via clamp+mul; etc.) — tracked as an M3 follow-up,
// not a single-op table entry. Left out of node-ops.json so nothing claims them.
const CURATED: Record<string, OpEntry> = {};

const OP_RE =
  /spirv\.(GL\.[A-Za-z0-9]+|FAdd|FSub|FMul|FDiv|FMod|FRem|Dot|FOrdLessThan|FOrdGreaterThan|FOrdEqual)/g;

function harvestOp(tmp: string, expr: string): string | undefined {
  const frag = `#version 450
layout(location = 0) in vec2 vv;
layout(location = 0) out vec4 o;
void main() { float u = vv.x, v = vv.y; vec3 va = vec3(vv, 0.0), vb = vec3(0.5), vc = vec3(1.0); o = ${expr}; }
`;
  writeFileSync(join(tmp, "p.frag"), frag);
  try {
    execFileSync("glslangValidator", ["-V", join(tmp, "p.frag"), "-o", join(tmp, "p.spv")], { stdio: "ignore" });
  } catch {
    return undefined;
  }
  let mlir: string;
  try {
    mlir = execFileSync(`${LLVM}/bin/mlir-translate`, ["--deserialize-spirv", join(tmp, "p.spv")], { encoding: "utf8" });
  } catch {
    return undefined; // GLSL.std.450 op the deserializer can't read (curated instead)
  }
  const ops = [...mlir.matchAll(OP_RE)].map((m) => `spirv.${m[1]}`);
  return [...new Set(ops)][0];
}

function main(): void {
  const outPath = process.argv[2];
  if (!outPath) {
    console.error("usage: bun harvest.ts <node-ops.json output>");
    process.exit(64);
  }
  const tmp = mkdtempSync(join(tmpdir(), "hylo-harvest-"));
  const ops: Record<string, OpEntry> = {};
  let curatedUsed = 0;
  try {
    for (const p of probes) {
      const op = harvestOp(tmp, p.expr);
      if (op) ops[p.tsl] = { op, arity: p.arity, shape: p.shape, harvested: true };
      else if (CURATED[p.tsl]) {
        ops[p.tsl] = CURATED[p.tsl]!;
        curatedUsed++;
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const sorted = Object.fromEntries(Object.keys(ops).toSorted().map((k) => [k, ops[k]]));
  const harvested = Object.values(sorted).filter((e) => e.harvested).length;
  writeFileSync(
    outPath,
    JSON.stringify(
      { schemaVersion: "hylo.tsl-node-ops.v1", source: "glslang + mlir-translate (+ curated)", count: Object.keys(sorted).length, harvested, curated: curatedUsed, ops: sorted },
      null,
      2,
    ) + "\n",
  );
  console.log(`node-ops.json: ${Object.keys(sorted).length} mappings (${harvested} harvested, ${curatedUsed} curated)`);
}

main();
