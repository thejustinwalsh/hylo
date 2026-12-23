import { test, expect } from "bun:test";
import {
  loadVerifiedOps,
  gateMaterials,
  emitMaterial,
  bakeShaders,
  type BakeMaterial,
} from "./bake.ts";
import { join } from "node:path";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import matrix from "./coverage/coverage.json";
import * as T from "three/tsl";

test("the matrix tracks every three.js export and points to local fixtures", () => {
  const verified = loadVerifiedOps();
  const listed = matrix.entries.map((entry) => entry.name).toSorted();
  expect(listed).toEqual(Object.keys(T).toSorted());
  expect(listed).toHaveLength(matrix.total);
  expect(verified.size).toBe(matrix.verified);
  for (const fixture of new Set(matrix.entries.map((entry) => entry.test).filter(Boolean))) {
    expect(existsSync(join(import.meta.dir, "../..", fixture!))).toBe(true);
  }
  for (const op of matrix.entries) {
    expect(verified.has(op.name)).toBe(op.status === "verified");
  }
  expect(verified.has("mix")).toBe(true); // a core math op that is verified
  expect(verified.has("compute")).toBe(false); // a blocked op must not be in the set
});

// A NodeLike stub: one captured op, all node kinds known.
function stubRoot(op: string): any {
  return {
    type: "MathNode",
    getCacheKey: () => `key-${op}`,
    traverse(cb: (n: any) => void) {
      cb(this);
    },
    method: op,
  };
}

test("gateMaterials emits covered ops and reports uncovered ones as fallback", () => {
  const verified = new Set(["mix"]);
  const materials: BakeMaterial[] = [
    { name: "ok", stage: "fragment", root: stubRoot("mix") },
    { name: "nope", stage: "fragment", root: stubRoot("dFdx") },
  ];
  const { emittable, fallback } = gateMaterials(materials, verified);
  expect(emittable.map((m) => m.name)).toEqual(["ok"]);
  expect(fallback).toHaveLength(1);
  expect(fallback[0].name).toBe("nope");
  expect(fallback[0].reason).toContain("dFdx");
});

test("emitMaterial produces valid SPIR-V and the graphKey for a real gradient", () => {
  const root = T.mix(T.vec3(0.1, 0.2, 0.9), T.vec3(1.0, 0.45, 0.1), T.uv().x);
  const input = emitMaterial({ name: "gradient", stage: "fragment", root }, T);
  expect(input.graphKey.length).toBeGreaterThan(0);
  expect(input.stage).toBe("fragment");
  // SPIR-V magic 0x07230203, little-endian.
  expect(new DataView(input.spv.buffer, input.spv.byteOffset, 4).getUint32(0, true)).toBe(
    0x07230203,
  );
});

test("bakeShaders emits the emittable material and reports the blocked one", () => {
  const verified = new Set(["mix"]); // mix verified, dFdx not
  const out = mkdtempSync(join(tmpdir(), "bake-"));
  try {
    const materials: BakeMaterial[] = [
      {
        name: "gradient",
        stage: "fragment",
        root: T.mix(T.vec3(0, 0, 0), T.vec3(1, 1, 1), T.uv().x),
      },
      { name: "deriv", stage: "fragment", root: T.dFdx(T.uv().x) }, // uses an unverified op
    ];
    const { result, fallback } = bakeShaders(materials, verified, T, out);
    expect(result.manifest.entries).toHaveLength(1);
    expect(result.manifest.entries[0].graphKey.length).toBeGreaterThan(0);
    expect(existsSync(result.manifestPath)).toBe(true);
    expect(fallback.map((f) => f.name)).toEqual(["deriv"]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

for (const stage of ["vertex", "compute"] as const) {
  test(`a covered graph cannot be baked as a ${stage} shader by the fragment emitter`, () => {
    const material = { name: "unsupported", stage, root: stubRoot("mix") };
    const { emittable, fallback } = gateMaterials([material], new Set(["mix"]));
    expect(emittable).toEqual([]);
    expect(fallback).toHaveLength(1);
    expect(fallback[0]).toMatchObject({ name: material.name, stage });
    expect(fallback[0]!.reason).toContain(stage);
    expect(() => emitMaterial(material, T)).toThrow(/fragment/);
  });
}
