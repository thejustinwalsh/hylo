// The empirical half of the AOT soundness gate for live three.js graphs. The static gate
// (packages/core shaderAotGatePass) proves a shader's structure can't depend on runtime
// state; this test confirms that proof against three.js itself, because the structure the
// gate reasons about IS Node.getCacheKey() — the key three.js dedupes shader programs by.
//
// Two facts must hold for the AOT premise to be sound, and this asserts both directly:
//   1. A uniform's runtime VALUE does not enter the cache key — so an eligible, uniform-
//      only shader compiles once and the precompiled artifact stays valid every frame.
//   2. A runtime value reaching build-time JS control flow DOES change the cache key — so
//      such a shader genuinely specializes per state, and AOT-precompiling it would bind
//      the wrong program. That is exactly the hazard the static gate blocks.
//
// If the gate's static decision and this empirical key behaviour ever disagree, one of
// them is wrong; keeping them side by side is the cross-check.
// Run: bun native/shader/cachekey-invariance.test.ts
import assert from "node:assert/strict";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, (...a: unknown[]) => { getCacheKey(force?: boolean): unknown }>;
const { float, mix, uniform, vec3 } = TSL as unknown as {
  float: (n: number) => unknown;
  vec3: (r: number, g: number, b: number) => unknown;
  uniform: (v: number) => { value: number; getCacheKey(force?: boolean): unknown };
  mix: (a: unknown, b: unknown, t: unknown) => { getCacheKey(force?: boolean): unknown };
};

// (1) Eligible: uniform value rides OUTSIDE the cache key. Build once, change the value the
// way a real frame would, and the structural key must not move.
const u = uniform(0.2);
const eligible = mix(vec3(0.1, 0.2, 0.9), vec3(1.0, 0.4, 0.1), u);
const before = eligible.getCacheKey(true);
u.value = 0.9;
const after = eligible.getCacheKey(true);
assert.equal(before, after, "uniform value must not enter the cache key — an eligible shader's structure is frame-invariant");

// (2) Hazard: a JS branch on a runtime value specializes the graph, so the key changes
// across states. This is precisely the shape the static gate marks `skipped`.
function buildBranched(mode: number): { getCacheKey(force?: boolean): unknown } {
  let c = vec3(0.0, 0.0, 0.0);
  if (mode > 0.5) c = vec3(1.0, 0.0, 0.0); // build-time JS control flow on a runtime value
  return mix(c, vec3(1.0, 1.0, 1.0), float(0.5));
}
const keyLo = buildBranched(0.2).getCacheKey(true);
const keyHi = buildBranched(0.9).getCacheKey(true);
assert.notEqual(keyLo, keyHi, "a runtime branch must change the cache key — this is the hazard the gate blocks");

console.log("cachekey-invariance PASS: uniform value preserves the graph key, a runtime branch changes it");
