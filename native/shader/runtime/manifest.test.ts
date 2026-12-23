// M6: the manifest is the contract between build and runtime. The build records, for
// every AOT-compiled shader, its graph cache key, a per-stage source hash, and the
// precompiled artifact for each native target; the runtime resolver looks a shader up
// by either key and hands back the artifact to bind. This test pins that round-trip and
// the integrity guarantees the rail relies on. Run: bun runtime/manifest.test.ts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ShaderRecord, buildManifest, loadManifest, sourceHash, writeManifest } from "./manifest.ts";

// sourceHash is the runtime-side key: deterministic, stage-scoped, order-independent of
// anything but the bytes + stage. Same source+stage → same hash; either differs → differs.
const codeA = "void main() { /* a */ }";
assert.equal(sourceHash(codeA, "fragment"), sourceHash(codeA, "fragment"), "hash is deterministic");
assert.notEqual(sourceHash(codeA, "fragment"), sourceHash(codeA, "vertex"), "stage is part of the key");
assert.notEqual(sourceHash(codeA, "fragment"), sourceHash(codeA + " ", "fragment"), "source bytes are part of the key");

const records: ShaderRecord[] = [
  {
    graphKey: "tsl:mixgradient:v1",
    stage: "fragment",
    code: codeA,
    name: "GradientMaterial",
    artifacts: [
      { target: "vulkan", format: "spirv", bytes: new Uint8Array([3, 2, 35, 7, 9, 9, 9, 9]) },
      { target: "opengl", format: "glsl", source: "#version 450\nvoid main(){}\n" },
      { target: "directx", format: "hlsl", source: "void main(){}", note: "dxc absent" },
    ],
  },
];

const dir = mkdtempSync(join(tmpdir(), "hylo-manifest-"));
try {
  const manifest = buildManifest(records, { three: "0.184.0", artifactDir: dir });
  const path = join(dir, "shaders.manifest.json");
  writeManifest(path, manifest);
  const loaded = loadManifest(path);

  assert.equal(loaded.schemaVersion, manifest.schemaVersion, "schema version round-trips");
  assert.equal(loaded.three, "0.184.0", "three version is recorded for cross-version safety");
  assert.equal(loaded.entries.length, 1, "one entry per recorded shader stage");

  const entry = loaded.entries[0]!;
  assert.equal(entry.graphKey, "tsl:mixgradient:v1", "graph key preserved (bypass lookup)");
  assert.equal(entry.stage, "fragment");
  assert.equal(entry.sourceHash, sourceHash(codeA, "fragment"), "source hash recomputes to the runtime key");

  // Each target carries a relative file path and a sha256 — the runtime verifies the
  // bytes it loads against the digest, so a stale/corrupt artifact fails loud, not wrong.
  const vk = entry.targets.vulkan!;
  assert.match(vk.file, /\.spv$/, "vulkan artifact written as .spv");
  assert.match(vk.sha256, /^[0-9a-f]{64}$/, "sha256 digest recorded for integrity");
  assert.ok(entry.targets.opengl!.file.endsWith(".glsl"), "opengl artifact written as .glsl");
  assert.ok(entry.targets.directx!.file.endsWith(".hlsl"), "directx artifact written as .hlsl");

  console.log(`M6 manifest PASS: ${loaded.entries.length} entry, targets [${Object.keys(entry.targets).join(", ")}], integrity digests present`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
