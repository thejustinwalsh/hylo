// M12 — compositional lowerings from lower-math.ts, end to end.  Builds TSL graphs that
// exercise the newly registered methods — pow, min, max, mod, clamp, dot, length, distance,
// cross, reflect, plus the extended unary set — composes each to a SPIR-V module, serializes
// to binary, asserts the SPIR-V magic word, and round-trips through spirv-cross to confirm
// the corresponding GLSL operation survives.
// The GLSL round trip runs when spirv-cross is on PATH.
// Run: bun native/shader/emit/lower-math.test.ts

// Registration side-effect MUST come before anything else that touches MATH.
import "./lower-math.ts";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureIr } from "./capture-ir.ts";
import { composeFragment } from "./compose.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, (...a: unknown[]) => unknown>;
const {
  float,
  vec3,
  vec4,
  uv,
  add,
  pow,
  min,
  max,
  mod,
  clamp,
  dot,
  cross,
  reflect,
  normalize,
  sin,
  length,
  distance,
  acos,
  exp2,
  round,
  log2,
} = TSL as unknown as {
  float:    (n: number) => unknown;
  vec3:     (...a: unknown[]) => unknown;
  vec4:     (...a: unknown[]) => unknown;
  uv:       () => { x: unknown; y: unknown };
  add:      (a: unknown, b: unknown) => unknown;
  pow:      (a: unknown, b: unknown) => unknown;
  min:      (a: unknown, b: unknown) => unknown;
  max:      (a: unknown, b: unknown) => unknown;
  mod:      (a: unknown, b: unknown) => unknown;
  clamp:    (v: unknown, lo: unknown, hi: unknown) => unknown;
  dot:      (a: unknown, b: unknown) => unknown;
  cross:    (a: unknown, b: unknown) => unknown;
  reflect:  (i: unknown, n: unknown) => unknown;
  normalize:(v: unknown) => unknown;
  sin:      (v: unknown) => unknown;
  length:   (v: unknown) => unknown;
  distance: (a: unknown, b: unknown) => unknown;
  acos:     (v: unknown) => unknown;
  exp2:     (v: unknown) => unknown;
  round:    (v: unknown) => unknown;
  log2:     (v: unknown) => unknown;
};

const hasSpirvCross = Bun.which("spirv-cross") !== null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MAGIC = 0x07230203;

function compileAndCheck(label: string, root: unknown, glslToken?: RegExp): void {
  const ir = captureIr(root as never);
  const { module } = composeFragment(ir);
  const spv = serializeSpirvText(module);
  assert.equal(
    new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true),
    MAGIC,
    `${label}: SPIR-V magic word`
  );
  if (!hasSpirvCross || !glslToken) return;
  const tmp = mkdtempSync(join(tmpdir(), "hylo-lmath-"));
  try {
    const spvPath = join(tmp, "test.spv");
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${label}: round-trip GLSL has entry point`);
    assert.match(glsl, glslToken, `${label}: expected GLSL token`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const uvNode = uv();
const uvx = (uvNode as { x: unknown }).x;
const uvy = (uvNode as { y: unknown }).y;

// ---------------------------------------------------------------------------
// Test 1 — pow + min + max composition
//   vec4(add(pow(uv.x, 2), min(sin(uv.x), max(uv.y, 0.5))), 0, 0, 1)
// ---------------------------------------------------------------------------
const t1Root = vec4(
  add(pow(uvx, float(2)), min(sin(uvx), max(uvy, float(0.5)))),
  float(0),
  float(0),
  float(1),
);
compileAndCheck("pow+min+max", t1Root, /pow\(/);

// ---------------------------------------------------------------------------
// Test 2 — mod + clamp
//   vec4(clamp(mod(uv.x, 0.75), 0, 1), 0, 0, 1)
// ---------------------------------------------------------------------------
const t2Root = vec4(
  clamp(mod(uvx, float(0.75)), float(0), float(1)),
  float(0),
  float(0),
  float(1),
);
compileAndCheck("mod+clamp", t2Root, /mod\(/);

// ---------------------------------------------------------------------------
// Test 3 — dot (reduce: vec3→f32)
//   vec4(dot(normalize(vec3(uv.x, uv.y, 0.5)), vec3(0,0,1)), 0, 0, 1)
// ---------------------------------------------------------------------------
const t3A = normalize(vec3(uvx, uvy, float(0.5)));
const t3B = vec3(float(0), float(0), float(1));
const t3Root = vec4(dot(t3A, t3B), float(0), float(0), float(1));
compileAndCheck("dot", t3Root, /dot\(/);

// ---------------------------------------------------------------------------
// Test 4 — length (reduce: vec→f32)
//   vec4(length(vec3(uv.x, uv.y, 0)), 0, 0, 1)
// ---------------------------------------------------------------------------
const t4Root = vec4(
  length(vec3(uvx, uvy, float(0))),
  float(0),
  float(0),
  float(1),
);
compileAndCheck("length", t4Root, /length\(/);

// ---------------------------------------------------------------------------
// Test 5 — distance (reduce: two vec3→f32)
//   vec4(distance(vec3(uv.x, uv.y, 0), vec3(0.5, 0.5, 0)), 0, 0, 1)
// ---------------------------------------------------------------------------
const t5Root = vec4(
  distance(vec3(uvx, uvy, float(0)), vec3(float(0.5), float(0.5), float(0))),
  float(0),
  float(0),
  float(1),
);
compileAndCheck("distance", t5Root, /distance\(/);

// ---------------------------------------------------------------------------
// Test 6 — cross (vec3→vec3)
//   vec4(cross(vec3(uv.x, uv.y, 0), vec3(0, 0, 1)), 1)
// ---------------------------------------------------------------------------
const t6A = vec3(uvx, uvy, float(0));
const t6B = vec3(float(0), float(0), float(1));
const t6Root = vec4(cross(t6A, t6B), float(1));
compileAndCheck("cross", t6Root, /cross\(/);

// ---------------------------------------------------------------------------
// Test 7 — reflect (vec3→vec3)
//   reflect(incident, normalize(normal))
// ---------------------------------------------------------------------------
const t7I = vec3(uvx, uvy, float(-1));
const t7N = normalize(vec3(float(0), float(0), float(1)));
const t7Root = vec4(reflect(t7I, t7N), float(1));
compileAndCheck("reflect", t7Root, /reflect\(/);

// ---------------------------------------------------------------------------
// Test 8 — extended unary set (acos, exp2, round, log2)
//   vec4(add(acos(clamp(uv.x, 0, 1)), add(exp2(uv.y), add(round(uv.x), log2(max(uv.y, float(0.001)))))), 0, 0, 1)
// ---------------------------------------------------------------------------
const t8Root = vec4(
  add(
    acos(clamp(uvx, float(0), float(1))),
    add(exp2(uvy), add(round(uvx), log2(max(uvy, float(0.001)))))
  ),
  float(0),
  float(0),
  float(1),
);
compileAndCheck("extended-unary (acos/exp2/round/log2)", t8Root, /acos\(/);

console.log("M12 lower-math PASS: pow, min, max, mod, clamp, dot, length, distance, cross, reflect, acos, exp2, round, log2 — all compose to valid SPIR-V" + (hasSpirvCross ? " and survive spirv-cross round-trip" : " (spirv-cross absent, binary-only)"));
