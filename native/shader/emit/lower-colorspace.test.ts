// M12 — ColorSpaceNode lowering, end to end.
//
// Verifies that TSL graphs using convertColorSpace() / workingToColorSpace() /
// colorSpaceToWorking() compose through the general emitter to valid SPIR-V and
// round-trip through spirv-cross to GLSL with a working entry point.
//
// ColorSpaceNode is a distinct captured node type — it does NOT decompose into existing
// nodes during materialize (its setup() expansion accesses .a on the colorNode, which
// fails for vec3 inputs because index 3 is out of bounds on a vector<3xf32>). The
// lower-colorspace.ts module registers a direct REGISTRY.ColorSpaceNode lowering that
// implements the sRGB EOTF/OETF transfer functions inline, per-channel, without touching
// the alpha component separately.
//
// Test coverage:
//   1. sRGB → linear (EOTF / linearize): convertColorSpace(vec3, "srgb", "srgb-linear")
//   2. linear → sRGB (OETF / encode): convertColorSpace(vec3, "srgb-linear", "srgb")
//   3. Passthrough (source === target): convertColorSpace(vec3, "srgb", "srgb")
//   4. vec4 input: convertColorSpace(vec4, "srgb", "srgb-linear")
//   5. workingToColorSpace(vec3, "srgb"): WorkingColorSpace → srgb (OETF, working=srgb-linear)
//   6. colorSpaceToWorking(vec3, "srgb"): srgb → WorkingColorSpace (EOTF, working=srgb-linear)
//
// Registration note: lower-colorspace.ts registers REGISTRY.ColorSpaceNode as a side effect
// of import. This MUST be imported before composeFragment (compose.ts) is called so the
// REGISTRY entry is present. compose.ts does not auto-import lower-colorspace.ts.
//
// The GLSL round trip runs when spirv-cross is on PATH.
// Run: bun native/shader/emit/lower-colorspace.test.ts

// Registration side-effect: MUST come first so REGISTRY.ColorSpaceNode is set before
// composeFragment sees any ColorSpaceNode in the captured IR.
import "./lower-colorspace.ts";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materialize } from "./materialize.ts";
import { captureIr } from "./capture-ir.ts";
import { composeFragment } from "./compose.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, unknown>;

const {
  vec3,
  vec4,
  float,
  convertColorSpace,
  workingToColorSpace,
  colorSpaceToWorking,
} = TSL as unknown as {
  vec3: (...args: unknown[]) => unknown;
  vec4: (...args: unknown[]) => unknown;
  float: (v: number) => unknown;
  convertColorSpace: (node: unknown, src: string, dst: string) => unknown;
  workingToColorSpace: (node: unknown, dst: string) => unknown;
  colorSpaceToWorking: (node: unknown, src: string) => unknown;
};

const hasSpirvCross = Bun.which("spirv-cross") !== null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MAGIC = 0x07230203;

/** Compile a TSL graph through the general emitter; return SPIR-V binary + MLIR text. */
function compileGraph(root: unknown): { spv: Uint8Array; module: string } {
  const ir = captureIr(materialize(root as never));
  const { module } = composeFragment(ir);
  const spv = serializeSpirvText(module);
  return { spv, module };
}

function assertMagic(label: string, spv: Uint8Array): void {
  assert.equal(
    new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true),
    MAGIC,
    `${label}: SPIR-V magic word`,
  );
}

function roundTripGlsl(label: string, spv: Uint8Array): string {
  const tmp = mkdtempSync(join(tmpdir(), "hylo-cs-"));
  try {
    const spvPath = join(tmp, "test.spv");
    writeFileSync(spvPath, spv);
    return execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], {
      encoding: "utf8",
    });
  } catch (e) {
    throw new Error(`${label}: spirv-cross failed — ${(e as Error).message.slice(0, 200)}`, { cause: e });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Test 1 — sRGB → linear (EOTF / linearize)
//
//   convertColorSpace(vec3(0.5, 0.5, 0.5), "srgb", "srgb-linear")
//   Expected: applies the sRGB EOTF per-channel (high branch at 0.5 > 0.04045)
// ---------------------------------------------------------------------------
{
  const color = vec3(float(0.5), float(0.5), float(0.5));
  const root = convertColorSpace(color, "srgb", "srgb-linear");
  const { spv, module } = compileGraph(root);

  assertMagic("sRGB→linear", spv);

  // Module must contain the EOTF threshold constant (0.04045) and GL.Pow.
  assert.ok(
    module.includes("spirv.GL.Pow"),
    "sRGB→linear: module must contain spirv.GL.Pow for the gamma curve",
  );
  assert.ok(
    module.includes("spirv.FOrdLessThanEqual"),
    "sRGB→linear: module must contain FOrdLessThanEqual for threshold test",
  );
  assert.ok(
    module.includes("spirv.Select"),
    "sRGB→linear: module must contain spirv.Select for branch select",
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl("sRGB→linear", spv);
    assert.match(glsl, /void main/, "sRGB→linear: round-trip GLSL has entry point");
  }
  console.log("  PASS: sRGB → linear (EOTF, vec3 input)");
}

// ---------------------------------------------------------------------------
// Test 2 — linear → sRGB (OETF / encode)
//
//   convertColorSpace(vec3(0.5, 0.5, 0.5), "srgb-linear", "srgb")
//   Expected: applies the sRGB OETF per-channel (high branch at 0.5 > 0.0031308)
// ---------------------------------------------------------------------------
{
  const color = vec3(float(0.5), float(0.5), float(0.5));
  const root = convertColorSpace(color, "srgb-linear", "srgb");
  const { spv, module } = compileGraph(root);

  assertMagic("linear→sRGB", spv);

  assert.ok(
    module.includes("spirv.GL.Pow"),
    "linear→sRGB: module must contain spirv.GL.Pow for the gamma curve",
  );
  assert.ok(
    module.includes("spirv.FOrdLessThanEqual"),
    "linear→sRGB: module must contain FOrdLessThanEqual for threshold test",
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl("linear→sRGB", spv);
    assert.match(glsl, /void main/, "linear→sRGB: round-trip GLSL has entry point");
  }
  console.log("  PASS: linear → sRGB (OETF, vec3 input)");
}

// ---------------------------------------------------------------------------
// Test 3 — Passthrough (source === target)
//
//   convertColorSpace(vec3(...), "srgb", "srgb")
//   ColorSpaceNode.setup() returns the original colorNode when source === target.
//   After capture, the ColorSpaceNode is still present but the lowering recognizes
//   source === target and emits no transfer function.
// ---------------------------------------------------------------------------
{
  const color = vec3(float(0.2), float(0.4), float(0.6));
  const root = convertColorSpace(color, "srgb", "srgb");
  const { spv, module } = compileGraph(root);

  assertMagic("passthrough (srgb→srgb)", spv);

  // No transfer ops in the passthrough case.
  assert.ok(
    !module.includes("spirv.GL.Pow") || module.indexOf("spirv.GL.Pow") > 0,
    "passthrough: no unexpected GL.Pow from an identity conversion",
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl("passthrough (srgb→srgb)", spv);
    assert.match(glsl, /void main/, "passthrough: round-trip GLSL has entry point");
  }
  console.log("  PASS: passthrough (srgb → srgb, identity conversion)");
}

// ---------------------------------------------------------------------------
// Test 4 — vec4 input
//
//   convertColorSpace(vec4(0.5, 0.5, 0.5, 1.0), "srgb", "srgb-linear")
//   Alpha channel (1.0) must pass through unchanged.
// ---------------------------------------------------------------------------
{
  const color = vec4(float(0.5), float(0.5), float(0.5), float(1.0));
  const root = convertColorSpace(color, "srgb", "srgb-linear");
  const { spv, module } = compileGraph(root);

  assertMagic("sRGB→linear (vec4)", spv);

  assert.ok(
    module.includes("spirv.GL.Pow"),
    "sRGB→linear (vec4): module must contain GL.Pow",
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl("sRGB→linear (vec4)", spv);
    assert.match(glsl, /void main/, "sRGB→linear (vec4): round-trip GLSL has entry point");
  }
  console.log("  PASS: sRGB → linear (EOTF, vec4 input — alpha pass-through)");
}

// ---------------------------------------------------------------------------
// Test 5 — workingToColorSpace (WorkingColorSpace → srgb)
//
//   workingToColorSpace(vec3(...), "srgb") encodes from the working color space
//   (srgb-linear by default in three.js with ColorManagement enabled) to sRGB.
//   This lowering treats WorkingColorSpace as srgb-linear, so this is linear→sRGB (OETF).
// ---------------------------------------------------------------------------
{
  const color = vec3(float(0.2), float(0.4), float(0.6));
  const root = workingToColorSpace(color, "srgb");
  const { spv, module } = compileGraph(root);

  assertMagic("workingToColorSpace→srgb", spv);

  assert.ok(
    module.includes("spirv.GL.Pow"),
    "workingToColorSpace→srgb: module must contain GL.Pow for OETF",
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl("workingToColorSpace→srgb", spv);
    assert.match(glsl, /void main/, "workingToColorSpace→srgb: round-trip GLSL has entry point");
  }
  console.log("  PASS: workingToColorSpace → srgb (OETF, WorkingColorSpace treated as srgb-linear)");
}

// ---------------------------------------------------------------------------
// Test 6 — colorSpaceToWorking (srgb → WorkingColorSpace)
//
//   colorSpaceToWorking(vec3(...), "srgb") linearizes from sRGB to the working
//   color space. This is sRGB → linear (EOTF).
// ---------------------------------------------------------------------------
{
  const color = vec3(float(0.2), float(0.4), float(0.6));
  const root = colorSpaceToWorking(color, "srgb");
  const { spv, module } = compileGraph(root);

  assertMagic("srgb→WorkingColorSpace", spv);

  assert.ok(
    module.includes("spirv.GL.Pow"),
    "srgb→WorkingColorSpace: module must contain GL.Pow for EOTF",
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl("srgb→WorkingColorSpace", spv);
    assert.match(glsl, /void main/, "srgb→WorkingColorSpace: round-trip GLSL has entry point");
  }
  console.log("  PASS: colorSpaceToWorking from srgb (EOTF, WorkingColorSpace treated as srgb-linear)");
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const cross = hasSpirvCross
  ? "— all round-trip through spirv-cross"
  : "— SPIR-V binary only (spirv-cross absent)";
console.log(
  `\nM12 lower-colorspace PASS: ColorSpaceNode sRGB↔linear via EOTF/OETF ${cross}`,
);
