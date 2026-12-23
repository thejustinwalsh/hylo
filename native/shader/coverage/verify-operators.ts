// Flip the lowerable operators in the coverage matrix. For each OPERATORS entry: emit →
// shim → SPIRV-Cross → assert the operator token survived, and on pass flip the matrix
// entry to verified with operators.test.ts as its differential. Mechanical, no LLM.
//
//   bun verify-operators.ts        # verify + flip, write coverage.json
//   bun verify-operators.ts --dry  # report only
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPERATORS, emitOperatorFragment } from "./operators.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const here = import.meta.dir;
const dry = process.argv.includes("--dry");
const TEST = "native/shader/coverage/operators.test.ts";

function verifyOne(tmp: string, tsl: string): string | null {
  const def = OPERATORS[tsl]!;
  let spv: Uint8Array;
  try {
    spv = serializeSpirvText(emitOperatorFragment(tsl));
  } catch (e) {
    return `serialize: ${(e as Error).message.split("\n")[0]}`;
  }
  if (spv.length < 4 || new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) !== 0x07230203) return "invalid SPIR-V magic";
  const spvPath = join(tmp, `${tsl}.spv`);
  writeFileSync(spvPath, spv);
  let glsl: string;
  try {
    glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
  } catch (e) {
    return `spirv-cross: ${(e as Error).message.split("\n")[0]}`;
  }
  if (!glsl.includes("void main")) return "round-trip GLSL has no entry point";
  if (!glsl.includes(def.token)) return `round-trip GLSL missing token ${JSON.stringify(def.token)}`;
  return null;
}

const matrixPath = join(here, "coverage.json");
const matrix = JSON.parse(readFileSync(matrixPath, "utf8")) as {
  entries: { name: string; status: string; test?: string; reason?: string }[];
  [k: string]: unknown;
};

const tmp = mkdtempSync(join(tmpdir(), "hylo-verify-ops-"));
const passed: string[] = [];
const failed: { tsl: string; detail: string }[] = [];
try {
  for (const tsl of Object.keys(OPERATORS)) {
    const err = verifyOne(tmp, tsl);
    if (err) failed.push({ tsl, detail: err });
    else passed.push(tsl);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const passedSet = new Set(passed);
let flipped = 0;
for (const e of matrix.entries) {
  if (passedSet.has(e.name) && e.status !== "verified") {
    e.status = "verified";
    e.test = TEST;
    delete e.reason;
    flipped++;
  }
}
const verified = matrix.entries.filter((e) => e.status === "verified").length;
const blocked = matrix.entries.filter((e) => e.status === "blocked").length;
const unmapped = matrix.entries.filter((e) => e.status === "unmapped").length;
Object.assign(matrix, { verified, blocked, unmapped });

console.log(`operators: ${passed.length} verified, ${failed.length} failed; flipped ${flipped}`);
if (failed.length) for (const f of failed) console.log(`  FAIL ${f.tsl}: ${f.detail}`);
console.log(`matrix: ${verified} verified, ${blocked} blocked, ${unmapped} unmapped (of ${matrix.entries.length})`);

if (!dry) {
  writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n");
  console.log("coverage.json updated");
}
if (failed.length) process.exit(1);
