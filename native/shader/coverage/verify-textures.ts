// Flip the texture-sample export nodes in the coverage matrix: emit → shim →
// SPIRV-Cross → assert "texture(" survived, flip on pass. Mechanical, no LLM.
//   bun verify-textures.ts        # verify + flip, write coverage.json
//   bun verify-textures.ts --dry  # report only
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEXTURES, emitTextureFragment } from "./textures.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const here = import.meta.dir;
const dry = process.argv.includes("--dry");
const TEST = "native/shader/coverage/textures.test.ts";

function verifyOne(tmp: string, name: string): string | null {
  const def = TEXTURES[name]!;
  let spv: Uint8Array;
  try {
    spv = serializeSpirvText(emitTextureFragment(name));
  } catch (e) {
    return `serialize: ${(e as Error).message.split("\n")[0]}`;
  }
  if (spv.length < 4 || new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) !== 0x07230203) return "invalid SPIR-V magic";
  const spvPath = join(tmp, `${name}.spv`);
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

const tmp = mkdtempSync(join(tmpdir(), "hylo-verify-tex-"));
const passed: string[] = [];
const failed: { name: string; detail: string }[] = [];
try {
  for (const name of Object.keys(TEXTURES)) {
    const err = verifyOne(tmp, name);
    if (err) failed.push({ name, detail: err });
    else passed.push(name);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const passedSet = new Set(passed);
let flipped = 0;
for (const e of matrix.entries) {
  if (passedSet.has(e.name) && e.status !== "verified") {
    if (!dry) {
      e.status = "verified";
      e.test = TEST;
      delete e.reason;
    }
    flipped++;
  }
}
const verified = matrix.entries.filter((e) => e.status === "verified").length;
const blocked = matrix.entries.filter((e) => e.status === "blocked").length;
const unmapped = matrix.entries.filter((e) => e.status === "unmapped").length;
if (!dry) Object.assign(matrix, { verified, blocked, unmapped });

console.log(`textures: ${passed.length} verified, ${failed.length} failed; ${dry ? "would flip" : "flipped"} ${flipped}`);
if (passed.length) console.log(`  PASS ${passed.join(", ")}`);
if (failed.length) for (const f of failed) console.log(`  FAIL ${f.name}: ${f.detail}`);
if (!dry) {
  const dryVerified = matrix.entries.filter((e) => e.status === "verified").length + flipped;
  console.log(`matrix: ${dryVerified} verified, ${blocked} blocked, ${unmapped - flipped} unmapped (of ${matrix.entries.length})`);
} else {
  console.log(`matrix (dry): ${verified} verified, ${blocked} blocked, ${unmapped} unmapped (of ${matrix.entries.length}); +${flipped} would flip`);
}

if (!dry) {
  writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n");
  console.log("coverage.json updated");
}
if (failed.length) process.exit(1);
