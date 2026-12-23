// TSL control-flow differential: each structured construct emits → shim → SPIRV-Cross →
// assert the construct's GLSL token survived (discard / if / while). Run: bun coverage/control-flow.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTROL_FLOW, emitControlFlowFragment } from "./control-flow.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const tmp = mkdtempSync(join(tmpdir(), "hylo-cf-"));
let n = 0;
try {
  for (const [name, def] of Object.entries(CONTROL_FLOW)) {
    const spv = serializeSpirvText(emitControlFlowFragment(name));
    assert.ok(
      spv.length >= 4 && new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) === 0x07230203,
      `${name}: did not serialize to valid SPIR-V`,
    );
    const spvPath = join(tmp, `${name}.spv`);
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${name}: round-trip GLSL has no entry point`);
    assert.ok(glsl.includes(def.token), `${name}: round-trip GLSL missing token ${JSON.stringify(def.token)}`);
    n++;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`control-flow PASS: ${n}/${Object.keys(CONTROL_FLOW).length} structured constructs lower to valid SPIR-V and survive the round-trip`);
console.log(`  ${Object.keys(CONTROL_FLOW).join(", ")}`);
