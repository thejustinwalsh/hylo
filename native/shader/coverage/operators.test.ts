// TSL operator differential: for each lowerable operator, emit its fragment → serialize
// through the shim → SPIRV-Cross back to GLSL → assert the operator's token survived
// (observable equivalence). Operands derive from uv so nothing constant-folds away.
// Run: bun coverage/operators.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPERATORS, emitOperatorFragment } from "./operators.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const tmp = mkdtempSync(join(tmpdir(), "hylo-ops-"));
let n = 0;
try {
  for (const [tsl, def] of Object.entries(OPERATORS)) {
    const spv = serializeSpirvText(emitOperatorFragment(tsl));
    assert.ok(
      spv.length >= 4 && new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) === 0x07230203,
      `${tsl}: did not serialize to valid SPIR-V`,
    );
    const spvPath = join(tmp, `${tsl}.spv`);
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${tsl}: round-trip GLSL has no entry point`);
    // The operator's token must survive the round-trip — proof the op lowered, not folded.
    assert.ok(glsl.includes(def.token), `${tsl}: round-trip GLSL missing token ${JSON.stringify(def.token)} (op ${def.spirv})`);
    n++;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`operators PASS: ${n}/${Object.keys(OPERATORS).length} — each lowers to valid SPIR-V and its token survives the round-trip`);
console.log(`  ${Object.keys(OPERATORS).join(", ")}`);
