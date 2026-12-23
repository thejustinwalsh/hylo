// TSL primitive differential: each type constructor / math constant emits → shim →
// SPIRV-Cross → assert the construction syntax (or the constant value) survived the
// round-trip (observable equivalence). Run: bun coverage/primitives.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRIMITIVES, emitPrimitiveFragment } from "./primitives.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const tmp = mkdtempSync(join(tmpdir(), "hylo-prim-"));
let n = 0;
try {
  for (const [tsl, def] of Object.entries(PRIMITIVES)) {
    const spv = serializeSpirvText(emitPrimitiveFragment(tsl));
    assert.ok(
      spv.length >= 4 && new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) === 0x07230203,
      `${tsl}: did not serialize to valid SPIR-V`,
    );
    const spvPath = join(tmp, `${tsl}.spv`);
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${tsl}: round-trip GLSL has no entry point`);
    assert.ok(glsl.includes(def.token), `${tsl}: round-trip GLSL missing token ${JSON.stringify(def.token)}`);
    n++;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`primitives PASS: ${n}/${Object.keys(PRIMITIVES).length} — constructors + constants lower to valid SPIR-V and survive the round-trip`);
console.log(`  ${Object.keys(PRIMITIVES).join(", ")}`);
