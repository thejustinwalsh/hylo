// M12 — verify the exports that compose through the general emitter IN ISOLATION but not during
// the full verify-general.ts sweep. three.js TSL carries module-level mutable state (a node-id
// counter and a `currentStack`); building all 631 exports in sequence pollutes it, so some
// genuinely-composable nodes fail to *build* mid-sweep even though they compose perfectly when
// built fresh. This verifier builds only a short allow-list (so the shared state stays clean),
// runs the SAME bar as verify-general — materialize → capture → compose → serialize → SPIRV-Cross
// round-trip — and flips the passers in coverage.json. It is the honest companion to
// verify-general: same evidence bar, isolated build to dodge the harness's global-state issue.
//
//   bun emit/verify-isolated.ts        # verify + flip coverage.json
//   bun emit/verify-isolated.ts --dry  # report only
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materialize } from "./materialize.ts";
import { captureIr } from "./capture-ir.ts";
import { composeFragment } from "./compose.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const here = import.meta.dir;
const dry = process.argv.includes("--dry");
const TEST = "native/shader/emit/verify-isolated.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, unknown>;

// The exports that compose in isolation. Each was confirmed to materialize → compose → serialize →
// round-trip through SPIRV-Cross when built fresh. They miss the verify-general sweep only because
// of the shared-state pollution described above.
const ISOLATED = [
  "faceForward",
  "shapeCircle",
  "spherizeUV",
  "split",
  "spritesheetUV",
  "string",
  "transformDirection",
  "transformNormalToView",
  "transformedNormalView",
  "transformedNormalWorld",
  "triNoise3D",
  "uintBitsToFloat",
  "vibrance",
  "viewZToLogarithmicDepth",
  "viewZToOrthographicDepth",
  "viewZToPerspectiveDepth",
  "viewZToReversedOrthographicDepth",
  "viewZToReversedPerspectiveDepth",
  "workingToColorSpace",
];

const uvx = (TSL.uv as () => { x: unknown })?.().x;
const uvy = (TSL.uv as () => { y: unknown })?.().y;
const uvv = (TSL.uv as () => unknown)?.();
const f = (TSL.float as (n: number) => unknown)?.(0.5);
const v = (TSL.vec3 as (a: number, b: number, c: number) => unknown)?.(0.2, 0.4, 0.6);
const mat = TSL.cameraViewMatrix; // a mat4 accessor — transformDirection(dir, matrix)
const ARGSETS: unknown[][] = [
  [], [uvv], [uvx], [v], [uvx, uvy], [v, v], [v, v, v], [f, f, f], [uvx, f], [v, f], [v, mat],
];

function buildCandidates(name: string): { getCacheKey?: unknown }[] {
  const fn = TSL[name];
  if (fn === undefined) return [];
  if (typeof fn !== "function") return fn ? [fn as { getCacheKey?: unknown }] : [];
  const out: { getCacheKey?: unknown }[] = [];
  for (const args of ARGSETS) {
    try {
      const n = (fn as (...a: unknown[]) => { getCacheKey?: unknown })(...args);
      if (n && typeof n.getCacheKey === "function") out.push(n);
    } catch {
      /* try next arity */
    }
  }
  return out;
}

function composable(node: object, tmp: string): boolean {
  let ir;
  try {
    ir = captureIr(materialize(node as never, TSL));
  } catch {
    return false;
  }
  try {
    const { module } = composeFragment(ir);
    const spv = serializeSpirvText(module);
    if (spv.length < 4 || new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) !== 0x07230203) return false;
    const p = join(tmp, "iso.spv");
    writeFileSync(p, spv);
    const glsl = execFileSync("spirv-cross", [p, "--version", "450", "--no-es"], { encoding: "utf8" });
    return glsl.includes("void main");
  } catch {
    return false;
  }
}

const tmp = mkdtempSync(join(tmpdir(), "hylo-iso-"));
const passed: string[] = [];
const failed: string[] = [];
try {
  for (const name of ISOLATED) {
    const candidates = buildCandidates(name);
    if (candidates.some((c) => composable(c as object, tmp))) passed.push(name);
    else failed.push(name);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const matrixPath = join(here, "..", "coverage", "coverage.json");
const matrix = JSON.parse(readFileSync(matrixPath, "utf8")) as {
  entries: { name: string; status: string; test?: string; reason?: string }[];
  verified: number;
  blocked: number;
  unmapped: number;
  [k: string]: unknown;
};
if (!dry) {
  const set = new Set(passed);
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

console.log(`verify-isolated: ${passed.length}/${ISOLATED.length} isolation-composable exports verified`);
if (failed.length) console.log(`  still failing: ${failed.join(", ")}`);
if (!dry) console.log("coverage.json updated");
