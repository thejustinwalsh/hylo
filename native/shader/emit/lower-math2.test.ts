// M12 — compositional lowerings from lower-math2.ts, end to end. Builds TSL graphs that
// exercise faceforward and refract, composes each to a SPIR-V module, serializes to binary,
// asserts the SPIR-V magic word, and round-trips through spirv-cross to confirm the entry
// point survives.
//
// dFdx / dFdy are NOT tested — spirv.DPdx / spirv.DPdy are absent from this MLIR build and
// were skipped at registration time (see lower-math2.ts for the probe result).
//
// The GLSL round trip runs when spirv-cross is on PATH.
// Run: bun native/shader/emit/lower-math2.test.ts

// Registration side-effect MUST come before anything that touches MATH.
import "./lower-math2.ts";
// lower-math.ts is imported transitively via compose.ts, but explicit import here makes the
// dependency visible and ensures MATH.dot is registered before faceforward/refract use it
// via the test's composeFragment path.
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
  faceforward,
  refract,
} = TSL as unknown as {
  float:       (n: number) => unknown;
  vec3:        (...a: unknown[]) => unknown;
  vec4:        (...a: unknown[]) => unknown;
  uv:          () => { x: unknown; y: unknown };
  faceforward: (N: unknown, I: unknown, Nref: unknown) => unknown;
  refract:     (I: unknown, N: unknown, eta: unknown) => unknown;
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
    `${label}: SPIR-V magic word`,
  );
  if (!hasSpirvCross) return;
  const tmp = mkdtempSync(join(tmpdir(), "hylo-lmath2-"));
  try {
    const spvPath = join(tmp, "test.spv");
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${label}: round-trip GLSL has entry point`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Test 1 — faceforward(N, I, Nref)
//   Standard surface-orientation test: N = up (0,0,1), I = incoming ray (0.6,0,-0.8),
//   Nref = (0.1,0.2,0.97).  dot(Nref,I) = 0.1·0.6 + 0.2·0 + 0.97·(−0.8) = −0.716 < 0,
//   so the result should equal N (the normal is already facing the incidence side).
//   vec4(faceforward(N, I, Nref), 1)
// ---------------------------------------------------------------------------
const ffN    = vec3(float(0),   float(0),   float(1));
const ffI    = vec3(float(0.6), float(0),   float(-0.8));
const ffNref = vec3(float(0.1), float(0.2), float(0.97));
const t1Root = vec4(faceforward(ffN, ffI, ffNref), float(1));
compileAndCheck("faceforward", t1Root);

// ---------------------------------------------------------------------------
// Test 2 — faceforward with reversed incidence direction (dot >= 0 → returns -N).
//   Nref·I = 0 + 0 + 0.8 = 0.8 ≥ 0, so faceforward should return −N.
// ---------------------------------------------------------------------------
const ffI2   = vec3(float(-0.6), float(0), float(0.8));
const t2Root = vec4(faceforward(ffN, ffI2, ffNref), float(1));
compileAndCheck("faceforward(negated incidence)", t2Root);

// ---------------------------------------------------------------------------
// Test 3 — refract(I, N, eta) — standard refraction (k > 0 case)
//   I=(0.6,0,-0.8), N=(0,0,1), eta=0.66.
//   dot(N,I) = -0.8; k = 1 - 0.66²·(1 - 0.64) = 1 - 0.4356·0.36 ≈ 0.843 > 0
// ---------------------------------------------------------------------------
const refI   = vec3(float(0.6), float(0),   float(-0.8));
const refN   = vec3(float(0),   float(0),   float(1));
const t3Root = vec4(refract(refI, refN, float(0.66)), float(1));
compileAndCheck("refract(k>0)", t3Root);

// ---------------------------------------------------------------------------
// Test 4 — refract total internal reflection (k < 0 → result should be 0).
//   eta=1.5 causes k < 0 for most incidence angles; the mask zeroes the output.
// ---------------------------------------------------------------------------
const t4Root = vec4(refract(refI, refN, float(1.5)), float(1));
compileAndCheck("refract(TIR k<0)", t4Root);

// ---------------------------------------------------------------------------
// Test 5 — uv-driven refract (uses actual fragment input, exercises the full pipeline)
// ---------------------------------------------------------------------------
const uvNode = uv();
const uvDrivenI = vec3((uvNode as { x: unknown }).x, (uvNode as { y: unknown }).y, float(-1));
const t5Root = vec4(refract(uvDrivenI, refN, float(0.9)), float(1));
compileAndCheck("refract(uv-driven I)", t5Root);

console.log(
  "M12 lower-math2 PASS: faceforward, refract" +
  " — registered and compose to valid SPIR-V" +
  (hasSpirvCross ? " with void main in spirv-cross round-trip" : " (spirv-cross absent, binary-only)") +
  ". dFdx/dFdy skipped (spirv.DPdx/DPdy absent from this MLIR build).",
);
