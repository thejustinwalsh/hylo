import { test, expect } from "bun:test";
import { bakeShaders, emitMaterial, loadVerifiedOps, type BakeMaterial } from "./bake.ts";
import { ShaderResolver } from "./runtime/resolver.ts";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as T from "three/tsl";

test("two fragment graphs without generated source resolve to their own SPIR-V", () => {
  const out = mkdtempSync(join(tmpdir(), "bakert-"));
  try {
    const materials: BakeMaterial[] = [
      { name: "gray", stage: "fragment", root: T.mix(T.vec3(0, 0, 0), T.vec3(1, 1, 1), T.uv().x) },
      { name: "red", stage: "fragment", root: T.mix(T.vec3(1, 0, 0), T.vec3(0, 0, 0), T.uv().x) },
    ];
    const [gray, red] = materials.map((m) => emitMaterial(m, T));
    expect(gray!.graphKey).not.toBe(red!.graphKey);
    expect(gray!.spv).not.toEqual(red!.spv);
    const { result, fallback } = bakeShaders(materials, loadVerifiedOps(), T, out);
    expect(fallback).toEqual([]);
    expect(result.manifest.entries).toHaveLength(2);
    const resolver = ShaderResolver.fromManifestFile(result.manifestPath, "vulkan");
    for (const shader of [gray!, red!]) {
      const artifact = resolver.byGraphKey(shader.graphKey, "fragment");
      expect(artifact?.name).toBe(shader.name);
      expect(artifact?.bytes).toEqual(shader.spv);
    }
    expect(resolver.bySource("", "fragment")).toBeNull();
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
