// The binding model's committed differential: each I/O binding pattern emits → shim →
// SPIRV-Cross → assert the GLSL declaration token (in / uniform / gl_FragCoord). These are
// the proofs the per-node binding coverage (verify-bindings.ts) composes against.
// Run: bun coverage/bindings.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BINDING_TOKENS, type BindingKind, emitBindingFragment } from "./bindings.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const tmp = mkdtempSync(join(tmpdir(), "hylo-bind-"));
const kinds: BindingKind[] = ["attribute", "varying", "uniform", "builtin"];
let n = 0;
try {
  for (const kind of kinds) {
    const spv = serializeSpirvText(emitBindingFragment(kind));
    assert.ok(
      spv.length >= 4 && new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) === 0x07230203,
      `${kind}: did not serialize to valid SPIR-V`,
    );
    const spvPath = join(tmp, `${kind}.spv`);
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${kind}: round-trip GLSL has no entry point`);
    const tokens = BINDING_TOKENS[kind];
    assert.ok(tokens.some((t) => glsl.includes(t)), `${kind}: round-trip GLSL missing any of ${JSON.stringify(tokens)}`);
    n++;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`bindings PASS: ${n}/${kinds.length} I/O patterns lower to valid SPIR-V and emit the right GLSL declaration`);
console.log(`  ${kinds.join(", ")}`);
