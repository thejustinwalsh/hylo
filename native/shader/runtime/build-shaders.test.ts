// M6 end-to-end: drive the real chain — emit spirv-dialect → C-ABI shim → SPIR-V →
// fan-out (every native target) → manifest + artifacts → resolver round-trip. No fakes:
// this is the actual build producing the actual drop the runtime loads, and proving a
// resolver can bind it back. Run: bun runtime/build-shaders.test.ts
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitFragmentSpirv } from "../m2/emit-spirv.ts";
import { serializeSpirvText } from "../m2/serialize.ts";
import { buildShaderManifest } from "./build-shaders.ts";
import { ShaderResolver } from "./resolver.ts";
import { artifactPath } from "./manifest.ts";

// A real AOT shader: the example mix-gradient, emitted and serialized through the shim.
const spv = serializeSpirvText(emitFragmentSpirv({ colorA: [0.1, 0.2, 0.9], colorB: [1.0, 0.45, 0.1] }));
// The source three.js would generate for this graph (captured via Route 1 in production).
const generatedSource = "// three.js fragmentShader for GradientMaterial\nvoid main() { /* mix gradient */ }\n";

const outDir = mkdtempSync(join(tmpdir(), "hylo-build-shaders-"));
try {
  const { manifest, manifestPath } = buildShaderManifest(
    [{ graphKey: "tsl:gradient:v1", stage: "fragment", generatedSource, spv, name: "GradientMaterial" }],
    outDir,
  );

  assert.equal(manifest.entries.length, 1, "one shader in, one manifest entry out");
  const entry = manifest.entries[0]!;
  // Every available native target made it into the manifest with an artifact on disk
  // (resolved relative to the manifest, the way the runtime mounts the drop).
  for (const target of ["vulkan", "opengl", "webgl2", "directx", "metal"] as const) {
    const t = entry.targets[target];
    assert.ok(t, `manifest carries the ${target} target`);
    assert.ok(existsSync(artifactPath(manifestPath, t!)), `${target} artifact written to disk`);
  }
  // Vulkan's artifact is the real emitted SPIR-V.
  const vkBytes = await Bun.file(artifactPath(manifestPath, entry.targets.vulkan!)).bytes();
  assert.ok(vkBytes.length >= 4, "vulkan .spv has content");

  // The runtime resolver binds the real drop back, by both keys, sha256-verified.
  const resolver = ShaderResolver.fromManifestFile(manifestPath, "vulkan");
  const bySrc = resolver.bySource(generatedSource, "fragment");
  assert.ok(bySrc, "resolver resolves the real shader by its generated source");
  assert.equal(new DataView(bySrc!.bytes.buffer, bySrc!.bytes.byteOffset, 4).getUint32(0, true), 0x07230203, "resolved bytes are valid SPIR-V");
  assert.ok(resolver.byGraphKey("tsl:gradient:v1"), "resolver resolves the real shader by graph key");

  // GLSL target binds as text too.
  const glResolver = ShaderResolver.fromManifestFile(manifestPath, "opengl");
  const gl = glResolver.bySource(generatedSource, "fragment");
  assert.ok(gl && new TextDecoder().decode(gl.bytes).includes("void main"), "opengl artifact is real GLSL");

  console.log(`M6 build-shaders PASS: emit→shim→fan-out→manifest→resolver round-trips; ${Object.keys(entry.targets).length} targets on disk`);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
