// M12 — re-verify the coverage matrix through the GENERAL emitter. For every lowerable-core
// node, build a graph that uses it, materialize + capture + compose it, and serialize. A node
// is "composable" iff that whole pipeline yields valid SPIR-V that round-trips through
// SPIRV-Cross — a far stronger bar than the standalone per-node differentials, because it
// tests the node IN COMPOSITION with real type-checking. Composable nodes flip to verified
// (test = the general emitter); the rest report the exact missing node types / methods / ops,
// which is the precise gap list for the next registry-fill wave.
//
//   bun emit/verify-general.ts        # verify + flip coverage.json
//   bun emit/verify-general.ts --dry  # report only
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materialize } from "./materialize.ts";
import { captureIr } from "./capture-ir.ts";
import { composeFragment } from "./compose.ts";
import { MATH, OP, REGISTRY } from "./lower.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const here = import.meta.dir;
const dry = process.argv.includes("--dry");
const TEST = "native/shader/emit/verify-general.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, unknown>;

// Build candidate graphs using `name`: accessors/channels are used directly; functions are called
// with uv-derived arguments at a range of arities. We return ALL candidates that produce a node,
// not just the first — some functions accept a no-arg call that yields a degenerate node (e.g.
// `Var()` with nothing to wrap), so a node is "composable" iff ANY of its candidate builds compose.
function buildCandidates(name: string): { getCacheKey?: unknown }[] {
  const fn = TSL[name];
  if (fn === undefined) return [];
  if (typeof fn !== "function") return fn ? [fn as { getCacheKey?: unknown }] : [];
  const uvx = (TSL.uv as () => { x: unknown })?.().x;
  const uvy = (TSL.uv as () => { y: unknown })?.().y;
  const f = (TSL.float as (n: number) => unknown)?.(0.5);
  const v = (TSL.vec3 as (a: number, b: number, c: number) => unknown)?.(0.2, 0.4, 0.6);
  const tex = { isTexture: true, id: 1, uuid: "vg-tex" } as unknown; // texture() accepts a mock
  const argsets: unknown[][] = [
    [], [uvx], [uvx, uvy], [uvx, uvy, f], [uvx, f], [v], [v, v], [v, v, uvx], [tex], [tex, uvx],
    // remap/remapClamp-style 5-arg (node, inLow, inHigh, outLow, outHigh) and 3-arg mix/clamp.
    [v, f, f], [uvx, f, f, f, f], [v, f, f, f, f],
    // 3-vec (faceForward), 3-scalar (viewZTo* depth conversions: viewZ, near, far).
    [v, v, v], [f, f, f], [uvx, f, f],
  ];
  const out: { getCacheKey?: unknown }[] = [];
  for (const args of argsets) {
    try {
      const n = (fn as (...a: unknown[]) => { getCacheKey?: unknown })(...args);
      if (n && typeof n.getCacheKey === "function") out.push(n);
    } catch {
      /* try next arity */
    }
  }
  return out;
}

interface Gap {
  types: Set<string>;
  methods: Set<string>;
  ops: Set<string>;
}
function composable(node: object, gap: Gap, tmp: string): boolean {
  let ir;
  try {
    ir = captureIr(materialize(node as never, TSL));
  } catch {
    return false;
  }
  // Registry-membership: collect what's missing (the gap list) before attempting compose.
  let missing = false;
  for (const [, n] of ir.nodes) {
    if (!REGISTRY[n.type]) {
      gap.types.add(n.type);
      missing = true;
    }
    if (n.type === "MathNode" && n.method && !MATH[n.method]) {
      gap.methods.add(n.method);
      missing = true;
    }
    if (n.type === "OperatorNode" && n.op && !OP[n.op]) {
      gap.ops.add(n.op);
      missing = true;
    }
  }
  if (missing) return false;
  // Actually compose + serialize + round-trip (catches type mismatches the membership check can't).
  try {
    const { module } = composeFragment(ir);
    const spv = serializeSpirvText(module);
    if (spv.length < 4 || new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) !== 0x07230203) return false;
    const p = join(tmp, "g.spv");
    writeFileSync(p, spv);
    const glsl = execFileSync("spirv-cross", [p, "--version", "450", "--no-es"], { encoding: "utf8" });
    return glsl.includes("void main");
  } catch {
    return false;
  }
}

const matrixPath = join(here, "..", "coverage", "coverage.json");
const matrix = JSON.parse(readFileSync(matrixPath, "utf8")) as {
  entries: { name: string; status: string; category: string; test?: string; reason?: string }[];
  [k: string]: unknown;
};
const CORE = new Set(["constructor", "math", "operator", "accessor", "channel", "control-flow", "structural", "constant"]);
// HYLO_VG_ALL=1 widens the attempt set to every category (lighting-material, other) — used to
// measure how far the general emitter reaches beyond the core node set.
const ATTEMPT = process.env.HYLO_VG_ALL ? new Set([...CORE, "lighting-material", "other"]) : CORE;

const tmp = mkdtempSync(join(tmpdir(), "hylo-vg-"));
const flipped: string[] = [];
const gap: Gap = { types: new Set(), methods: new Set(), ops: new Set() };
let attempted = 0;
try {
  for (const e of matrix.entries) {
    if (!ATTEMPT.has(e.category)) continue;
    // A pathological export can throw outside the inner guards (e.g. a builder-only helper that
    // touches three.js global state on construction). One bad export must not abort the sweep.
    try {
      const candidates = buildCandidates(e.name);
      if (candidates.length === 0) continue;
      attempted++;
      // Composable iff ANY candidate build composes (skips degenerate no-arg forms).
      if (candidates.some((c) => composable(c as object, gap, tmp))) flipped.push(e.name);
    } catch {
      /* unbuildable export — leave as-is */
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (!dry) {
  const set = new Set(flipped);
  for (const e of matrix.entries) {
    if (set.has(e.name) && e.status !== "verified") {
      e.status = "verified";
      e.test = TEST;
      delete e.reason;
    }
  }
  matrix.verified = matrix.entries.filter((x) => x.status === "verified").length;
  matrix.blocked = matrix.entries.filter((x) => x.status === "blocked").length;
  matrix.unmapped = matrix.entries.filter((x) => x.status === "unmapped").length;
  writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n");
}

console.log(`verify-general: ${flipped.length}/${attempted} core nodes compose through the general emitter`);
console.log(`GAPS — missing node types (${gap.types.size}): ${[...gap.types].toSorted().join(", ")}`);
console.log(`GAPS — missing math methods (${gap.methods.size}): ${[...gap.methods].toSorted().join(", ")}`);
console.log(`GAPS — missing operators (${gap.ops.size}): ${[...gap.ops].toSorted().join(", ")}`);
if (!dry) console.log("coverage.json updated");
