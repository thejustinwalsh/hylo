// Flip the expansion-lowered builtins in the coverage matrix. For each EXPANSIONS entry:
// re-run the two-legged check (shared-formula identity vs the GLSL reference across a
// grid; emit → shim → valid SPIR-V → spirv-cross round-trip) and, on pass, flip the
// matrix entry to verified with this file's sibling test as its differential. Mechanical,
// no LLM. atan2 is recorded as blocked (no sound exact expansion — quadrant branch cuts).
//
//   bun verify-expansions.ts        # verify + flip, write coverage.json
//   bun verify-expansions.ts --dry  # report only
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPANSIONS, type Val, emitExpansionFragment, evalExpansion, glslReference } from "./expansions.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const here = import.meta.dir;
const dry = process.argv.includes("--dry");
const TEST = "native/shader/coverage/expansions.test.ts";
const TOL = 1e-5;

// Builtins with no sound exact expansion over the available primitives — recorded blocked
// so shaders using them keep the runtime path (gate blocks AOT). atan2 needs quadrant
// handling (branch cuts on sign(x), sign(y)); not a closed form over FMul/FAdd/Select.
const BLOCKED: Record<string, string> = {
  atan2: "no exact expansion over available primitives (quadrant branch cuts); keep runtime path",
};

function close(a: Val, b: Val): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= TOL;
  if (Array.isArray(a) && Array.isArray(b)) return a.every((ai, i) => Math.abs(ai - b[i]!) <= TOL);
  return false;
}

function identityHolds(tsl: string): string | null {
  for (const env of EXPANSIONS[tsl]!.samples) {
    const got = evalExpansion(tsl, env);
    const want = glslReference(tsl, env);
    if (!close(got, want)) return `identity off at ${JSON.stringify(env)}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`;
  }
  return null;
}

function spirvHolds(tmp: string, tsl: string): string | null {
  let spv: Uint8Array;
  try {
    spv = serializeSpirvText(emitExpansionFragment(tsl));
  } catch (e) {
    return `serialize: ${(e as Error).message.split("\n")[0]}`;
  }
  if (spv.length < 4 || new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) !== 0x07230203) {
    return "invalid SPIR-V magic";
  }
  const spvPath = join(tmp, `${tsl}.spv`);
  writeFileSync(spvPath, spv);
  let glsl: string;
  try {
    glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
  } catch (e) {
    return `spirv-cross: ${(e as Error).message.split("\n")[0]}`;
  }
  if (!glsl.includes("void main") || !/fragColor|_out|o_/.test(glsl)) return "round-trip GLSL has no fragment output";
  return null;
}

const matrixPath = join(here, "coverage.json");
const matrix = JSON.parse(readFileSync(matrixPath, "utf8")) as {
  entries: { name: string; status: string; test?: string; reason?: string }[];
  [k: string]: unknown;
};

const tmp = mkdtempSync(join(tmpdir(), "hylo-verify-expand-"));
const passed: string[] = [];
const failed: { tsl: string; detail: string }[] = [];
try {
  for (const tsl of Object.keys(EXPANSIONS)) {
    const idErr = identityHolds(tsl);
    const spvErr = idErr ? null : spirvHolds(tmp, tsl);
    if (idErr || spvErr) failed.push({ tsl, detail: idErr ?? spvErr! });
    else passed.push(tsl);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const passedSet = new Set(passed);
let flipped = 0;
let blocked = 0;
for (const e of matrix.entries) {
  if (passedSet.has(e.name) && e.status !== "verified") {
    e.status = "verified";
    e.test = TEST;
    delete e.reason;
    flipped++;
  } else if (BLOCKED[e.name] && e.status !== "verified") {
    e.status = "blocked";
    e.reason = BLOCKED[e.name];
    blocked++;
  }
}
const verified = matrix.entries.filter((e) => e.status === "verified").length;
const blockedTotal = matrix.entries.filter((e) => e.status === "blocked").length;
const unmapped = matrix.entries.filter((e) => e.status === "unmapped").length;
Object.assign(matrix, { verified, blocked: blockedTotal, unmapped });

console.log(`expansions: ${passed.length} verified, ${failed.length} failed; flipped ${flipped}, newly-blocked ${blocked}`);
if (failed.length) for (const f of failed) console.log(`  FAIL ${f.tsl}: ${f.detail}`);
console.log(`matrix: ${verified} verified, ${blockedTotal} blocked, ${unmapped} unmapped (of ${matrix.entries.length})`);

if (!dry) {
  writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n");
  console.log("coverage.json updated");
}
if (failed.length) process.exit(1);
