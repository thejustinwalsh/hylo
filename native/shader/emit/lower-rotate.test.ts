// M12 — RotateNode lowering, end to end.
//
// For each rotation case (2D and 3D):
//   1. Build a TSL graph using rotate(...).
//   2. materialize → captureIr → composeFragment → serializeSpirvText.
//   3. Assert SPIR-V magic 0x07230203.
//   4. Write a temp .spv, round-trip through spirv-cross --version 450 --no-es,
//      assert output contains "void main".
//
// The probe confirmed RotateNode is a DISTINCT captured node type (does not decompose
// into existing nodes at capture time). Both the 2D and 3D paths emit real SPIR-V GL
// trig ops (spirv.GL.Sin / spirv.GL.Cos) and the 3D path builds three mat4 rotation
// matrices via spirv.MatrixTimesMatrix then applies via spirv.MatrixTimesVector.
//
// The GLSL round trip runs when spirv-cross is on PATH.
// Run: bun native/shader/emit/lower-rotate.test.ts

// Registration side-effect MUST come first.
import "./lower-rotate.ts";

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
  uv,
  float,
  vec3,
  vec4,
  rotate,
} = TSL as unknown as {
  uv: () => unknown;
  float: (n: number) => unknown;
  vec3: (...args: unknown[]) => unknown;
  vec4: (...args: unknown[]) => unknown;
  rotate: (pos: unknown, angle: unknown) => unknown;
};

const hasSpirvCross = Bun.which("spirv-cross") !== null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MAGIC = 0x07230203;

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

function roundTripGlsl(spv: Uint8Array): string {
  const tmp = mkdtempSync(join(tmpdir(), "hylo-rotate-"));
  try {
    const spvPath = join(tmp, "test.spv");
    writeFileSync(spvPath, spv);
    return execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], {
      encoding: "utf8",
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Test 1 — 2D rotation: rotate(uv(), float(0.5))
//
//   uv() → vec2 position; float(0.5) → scalar angle.
//   Expected SPIR-V: GL.Sin / GL.Cos on scalar, FMul/FSub/FAdd, CompositeConstruct vec2.
//   Wrap in vec4 for the fragment output.
// ---------------------------------------------------------------------------
{
  const uvNode = uv();
  const angle = float(0.5);
  const rotated = rotate(uvNode, angle) as { x: unknown; y: unknown };
  const root = vec4(rotated.x, rotated.y, float(0), float(1));
  const { spv, module } = compileGraph(root);

  assertMagic("RotateNode-2D", spv);

  // The 2D path must emit trig ops on the scalar angle.
  assert.ok(
    module.includes("spirv.GL.Sin") && module.includes("spirv.GL.Cos"),
    "RotateNode-2D: module must contain GL.Sin and GL.Cos",
  );
  // Must not emit matrix ops — 2D rotation is component-wise, no mat needed.
  assert.ok(
    !module.includes("MatrixTimesMatrix"),
    "RotateNode-2D: 2D path must not use MatrixTimesMatrix",
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl(spv);
    assert.match(glsl, /void main/, "RotateNode-2D: round-trip GLSL has entry point");
  }
  console.log("  PASS: RotateNode 2D — rotate(uv, 0.5) → GL.Sin/GL.Cos, valid SPIR-V");
}

// ---------------------------------------------------------------------------
// Test 2 — 3D rotation: rotate(vec3(0.2,0.4,0.6), vec3(0.1,0.2,0.3))
//
//   vec3 position rotated by euler vec3 angle.
//   Expected: three mat4 builds (Rx, Ry, Rz), two MatrixTimesMatrix, one
//   MatrixTimesVector; result is vec3 (xyz extracted from vec4).
//   Wrap in vec4 for the fragment output.
// ---------------------------------------------------------------------------
{
  const pos = vec3(0.2, 0.4, 0.6);
  const euler = vec3(0.1, 0.2, 0.3);
  const rotated = rotate(pos, euler) as { x: unknown; y: unknown; z: unknown };
  const root = vec4(rotated.x, rotated.y, rotated.z, float(1));
  const { spv, module } = compileGraph(root);

  assertMagic("RotateNode-3D", spv);

  // The 3D path must emit matrix ops.
  assert.ok(
    module.includes("MatrixTimesMatrix"),
    "RotateNode-3D: module must contain MatrixTimesMatrix",
  );
  assert.ok(
    module.includes("MatrixTimesVector"),
    "RotateNode-3D: module must contain MatrixTimesVector",
  );
  assert.ok(
    module.includes("spirv.GL.Sin") && module.includes("spirv.GL.Cos"),
    "RotateNode-3D: module must contain GL.Sin and GL.Cos",
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl(spv);
    assert.match(glsl, /void main/, "RotateNode-3D: round-trip GLSL has entry point");
  }
  console.log("  PASS: RotateNode 3D — rotate(vec3, euler) → mat4×3, MatrixTimesVector, valid SPIR-V");
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const cross = hasSpirvCross
  ? "— all round-trip through spirv-cross"
  : "— SPIR-V binary only (spirv-cross absent)";
console.log(`\nM12 lower-rotate PASS: RotateNode (2D + 3D) ${cross}`);
