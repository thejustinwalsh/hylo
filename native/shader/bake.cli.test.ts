import { test, expect } from "bun:test";
import { bakeFromDescriptor, type SceneDescriptor } from "./bake.ts";
import { resolve, join } from "node:path";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

test("bakeFromDescriptor imports scene modules and bakes their materials", async () => {
  const out = mkdtempSync(join(tmpdir(), "bakecli-"));
  try {
    const descriptor: SceneDescriptor = {
      tsl: Bun.resolveSync("three/tsl", import.meta.dir),
      materials: [
        {
          name: "gradient",
          stage: "fragment",
          module: resolve(import.meta.dir, "testdata", "bake-scene.ts"),
          export: "gradient",
        },
      ],
    };
    const { result, fallback } = await bakeFromDescriptor(descriptor, out);
    expect(result.manifest.entries).toHaveLength(1);
    expect(fallback).toHaveLength(0);
    expect(existsSync(result.manifestPath)).toBe(true);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("the gradient example writes a loadable fragment from the checked-in descriptor", async () => {
  const out = mkdtempSync(join(tmpdir(), "bake-gradient-"));
  try {
    const cli = Bun.spawnSync([
      process.execPath,
      join(import.meta.dir, "bake.ts"),
      join(import.meta.dir, "testdata", "gradient.json"),
      out,
    ]);
    expect(cli.exitCode).toBe(0);
    const manifest = await Bun.file(join(out, "shaders.manifest.json")).json();
    expect(manifest.entries).toHaveLength(1);
    const [entry] = manifest.entries;
    expect(entry).toMatchObject({ name: "gradient", stage: "fragment" });
    expect(entry.targets.vulkan.format).toBe("spirv");
    const bytes = await Bun.file(join(out, entry.targets.vulkan.file)).bytes();
    expect(bytes.slice(0, 4)).toEqual(new Uint8Array([3, 2, 35, 7]));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
