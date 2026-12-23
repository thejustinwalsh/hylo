// M12 — compositional expansion lowerings, end to end.  Builds TSL graphs that exercise
// each method registered in lower-expansions.ts, composes each to a SPIR-V module,
// serializes to binary, asserts the SPIR-V magic word, and round-trips through spirv-cross
// to confirm the entry point and a fragment output are present.
//
// The GLSL round trip runs when spirv-cross is on PATH.
// Run: bun native/shader/emit/lower-expansions.test.ts

// Registration side-effect MUST come before compose or MATH lookups.
import "./lower-expansions.ts";
// lower-math.ts registers MATH.clamp / MATH.dot which are needed by saturate / lengthSq.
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
  vec4,
  uv,
  radians,
  degrees,
  trunc,
  oneMinus,
  reciprocal,
  negate,
  inverseSqrt,
  smoothstep,
  step,
} = TSL as unknown as {
  float:       (n: number) => unknown;
  vec4:        (...a: unknown[]) => unknown;
  uv:          () => { x: unknown; y: unknown };
  radians:     (v: unknown) => unknown;
  degrees:     (v: unknown) => unknown;
  trunc:       (v: unknown) => unknown;
  oneMinus:    (v: unknown) => unknown;
  reciprocal:  (v: unknown) => unknown;
  negate:      (v: unknown) => unknown;
  inverseSqrt: (v: unknown) => unknown;
  smoothstep:  (e0: unknown, e1: unknown, x: unknown) => unknown;
  step:        (edge: unknown, x: unknown) => unknown;
};

const hasSpirvCross = Bun.which("spirv-cross") !== null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MAGIC = 0x07230203;

function compileAndCheck(label: string, root: unknown): void {
  const ir = captureIr(root as never);
  const { module } = composeFragment(ir);
  const spv = serializeSpirvText(module);
  assert.equal(
    new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true),
    MAGIC,
    `${label}: SPIR-V magic word`
  );
  if (!hasSpirvCross) return;
  const tmp = mkdtempSync(join(tmpdir(), "hylo-lexp-"));
  try {
    const spvPath = join(tmp, "test.spv");
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${label}: round-trip GLSL has entry point`);
    // Fragment output: spirv-cross emits a layout(location=0) out variable.
    assert.match(glsl, /layout\(location = 0\) out/, `${label}: round-trip GLSL has fragment output`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const uvNode = uv();
const uvx = (uvNode as { x: unknown }).x;
const uvy = (uvNode as { y: unknown }).y;

// ---------------------------------------------------------------------------
// Test 1 — radians: convert degrees to radians, pass through as colour channel.
//   vec4(radians(uv.x), 0, 0, 1)
// ---------------------------------------------------------------------------
compileAndCheck("radians", vec4(radians(uvx), float(0), float(0), float(1)));

// ---------------------------------------------------------------------------
// Test 2 — degrees: convert radians to degrees.
//   vec4(degrees(uv.x), 0, 0, 1)
// ---------------------------------------------------------------------------
compileAndCheck("degrees", vec4(degrees(uvx), float(0), float(0), float(1)));

// ---------------------------------------------------------------------------
// Test 3 — trunc: round toward zero = sign(x)*floor(|x|).
//   vec4(trunc(uv.x), 0, 0, 1)
// ---------------------------------------------------------------------------
compileAndCheck("trunc", vec4(trunc(uvx), float(0), float(0), float(1)));

// ---------------------------------------------------------------------------
// Test 4 — oneMinus: 1 - x.
//   vec4(oneMinus(uv.x), 0, 0, 1)
// ---------------------------------------------------------------------------
compileAndCheck("oneMinus", vec4(oneMinus(uvx), float(0), float(0), float(1)));

// ---------------------------------------------------------------------------
// Test 5 — reciprocal: 1 / x.
//   vec4(reciprocal(uv.x), 0, 0, 1)
// ---------------------------------------------------------------------------
compileAndCheck("reciprocal", vec4(reciprocal(uvx), float(0), float(0), float(1)));

// ---------------------------------------------------------------------------
// Test 6 — negate: 0 - x.
//   vec4(negate(uv.x), 0, 0, 1)
// ---------------------------------------------------------------------------
compileAndCheck("negate", vec4(negate(uvx), float(0), float(0), float(1)));

// ---------------------------------------------------------------------------
// Test 7 — inverseSqrt: 1 / sqrt(x).
//   vec4(inverseSqrt(uv.x), 0, 0, 1)
// ---------------------------------------------------------------------------
compileAndCheck("inverseSqrt", vec4(inverseSqrt(uvx), float(0), float(0), float(1)));

// ---------------------------------------------------------------------------
// Test 8 — step: (x < edge) ? 0 : 1.
//   vec4(step(0.5, uv.x), 0, 0, 1)
// ---------------------------------------------------------------------------
compileAndCheck("step", vec4(step(float(0.5), uvx), float(0), float(0), float(1)));

// ---------------------------------------------------------------------------
// Test 9 — smoothstep: t=clamp((x-e0)/(e1-e0),0,1); t*t*(3-2t).
//   vec4(smoothstep(0, 1, uv.x), 0, 0, 1)
// ---------------------------------------------------------------------------
compileAndCheck("smoothstep", vec4(smoothstep(float(0), float(1), uvx), float(0), float(0), float(1)));

// ---------------------------------------------------------------------------
// Test 10 — composed chain: oneMinus + radians together.
//   vec4(oneMinus(radians(uv.x)), oneMinus(uv.y), 0, 1)
// ---------------------------------------------------------------------------
compileAndCheck(
  "oneMinus+radians (composed)",
  vec4(oneMinus(radians(uvx)), oneMinus(uvy), float(0), float(1))
);

console.log(
  "M12 lower-expansions PASS: radians, degrees, trunc, oneMinus, reciprocal, negate, inverseSqrt, step, smoothstep" +
  (hasSpirvCross ? " — all compose to valid SPIR-V and survive spirv-cross round-trip" : " — SPIR-V binary only (spirv-cross absent)")
);
