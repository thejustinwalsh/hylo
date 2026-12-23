// TSL texture-sample differential: each kind emits → shim → SPIRV-Cross →
// assert "texture(" survived the round-trip (ImageSampleImplicitLod → texture()). Run: bun coverage/textures.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitTextureFragment } from "./textures.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

// Test one representative per kind, not every export name — the mapping is deterministic.
const KINDS: Record<string, string> = {
  texture2D:   "texture",
  textureCube: "cubeTexture",
  texture3D:   "texture3D",
};

const tmp = mkdtempSync(join(tmpdir(), "hylo-tex-"));
let n = 0;
try {
  for (const [kind, name] of Object.entries(KINDS)) {
    const spv = serializeSpirvText(emitTextureFragment(name));
    assert.ok(
      spv.length >= 4 && new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) === 0x07230203,
      `${kind}: did not serialize to valid SPIR-V`,
    );
    const spvPath = join(tmp, `${kind}.spv`);
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${kind}: round-trip GLSL has no entry point`);
    assert.ok(glsl.includes("texture("), `${kind}: round-trip GLSL missing token "texture("`);
    n++;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`textures PASS: ${n}/${Object.keys(KINDS).length} texture-sample kinds lower to valid SPIR-V and survive the round-trip`);
console.log(`  ${Object.keys(KINDS).join(", ")}`);
