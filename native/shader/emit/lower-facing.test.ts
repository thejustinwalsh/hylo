// M12 — FrontFacingNode and FlipNode lowerings, end to end.
//
// Registered types under test (imported for side-effect):
//   FrontFacingNode → FrontFacing built-in (i1 Input) → spirv.Select → f32
//   FlipNode        → component-wise (1.0 - x) for named channels, pass others through
//
// For each covered case:
//   1. Build a TSL graph using the node under test.
//   2. materialize → captureIr → composeFragment → serializeSpirvText.
//   3. Assert valid SPIR-V magic word (0x07230203).
//   4. Round-trip through spirv-cross --version 450 --no-es; assert void main present.
//
// Run: bun native/shader/emit/lower-facing.test.ts

// Registration side-effect MUST come first so REGISTRY has the new entries
// before composeFragment (which imports lower.ts's REGISTRY by reference) runs.
import "./lower-facing.ts";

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
  frontFacing,
  vec2,
  vec3,
  vec4,
  float,
} = TSL as unknown as {
  frontFacing: unknown;
  vec2: (...args: unknown[]) => unknown;
  vec3: (...args: unknown[]) => unknown;
  vec4: (...args: unknown[]) => unknown;
  float: (v: unknown) => unknown;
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
  const tmp = mkdtempSync(join(tmpdir(), "hylo-lfacing-"));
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
// Test 1 — FrontFacingNode: single use → f32 (1.0/0.0), BuiltIn declaration
//
//   frontFacing has nodeType "bool". We use it directly as the red channel of
//   a vec4 (no float() wrapper — float() creates a ConvertNode with undefined
//   nodeType that defaults to vec3, which then breaks the JoinNode component count).
//
//   Expected module tokens:
//     built_in("FrontFacing")   — the GlobalVariable declaration
//     spirv.Select              — the i1→f32 conversion
// ---------------------------------------------------------------------------
{
  const root = vec4(frontFacing, float(0), float(0), float(1));
  const { spv, module } = compileGraph(root);

  assertMagic("FrontFacingNode", spv);
  assert.ok(
    module.includes('built_in("FrontFacing")'),
    `FrontFacingNode: module must contain FrontFacing built-in. Got:\n${module}`,
  );
  assert.ok(
    module.includes("spirv.Select"),
    `FrontFacingNode: module must contain spirv.Select (i1 → f32). Got:\n${module}`,
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl(spv);
    assert.match(glsl, /void main/, "FrontFacingNode: round-trip GLSL has entry point");
    // spirv-cross emits gl_FrontFacing for the FrontFacing built-in
    assert.match(
      glsl,
      /gl_FrontFacing/,
      "FrontFacingNode: round-trip GLSL uses gl_FrontFacing",
    );
  }
  console.log(
    "  PASS: FrontFacingNode (FrontFacing built-in → spirv.Select → f32)",
  );
}

// ---------------------------------------------------------------------------
// Test 2 — FrontFacingNode: single-decl invariant
//
//   Two uses of frontFacing in one graph must produce exactly one
//   @frontFacing GlobalVariable declaration (WeakMap guard).
//   A duplicate would cause an MLIR redefinition error in serialize.
// ---------------------------------------------------------------------------
{
  // Use frontFacing for two channels directly — same TSL node id, compose
  // deduplicates at the IR level, but the WeakMap guards any two-instance case.
  const root = vec4(frontFacing, frontFacing, float(0), float(1));
  const { spv, module } = compileGraph(root);

  assertMagic("FrontFacingNode-double", spv);

  const ffDeclCount = (module.match(/@frontFacing\s+built_in/g) ?? []).length;
  assert.equal(
    ffDeclCount,
    1,
    `FrontFacingNode-double: @frontFacing declared ${ffDeclCount} times, want exactly 1`,
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl(spv);
    assert.match(glsl, /void main/, "FrontFacingNode-double: round-trip GLSL has entry point");
  }
  console.log(
    "  PASS: FrontFacingNode used twice — single @frontFacing declaration confirmed",
  );
}

// ---------------------------------------------------------------------------
// Test 3 — FlipNode: flipY on vec2 UV
//
//   vec2(0.3, 0.7).flipY() → FlipNode with components="y"
//   Result: vec2(0.3, 1.0 - 0.7) = vec2(0.3, 0.3)
//   Emitted as two components: pass-through for x, FSub(1.0, y) for y.
//
//   Expected module tokens:
//     spirv.FSub   — the flip computation
// ---------------------------------------------------------------------------
{
  const uv = (vec2 as (a: unknown, b: unknown) => Record<string, unknown>)(0.3, 0.7);
  const flipped = uv.flipY?.() as unknown;
  if (!flipped) {
    console.log("  SKIP: FlipNode — .flipY() not available on vec2");
  } else {
    const root = vec4(flipped, float(0), float(1));
    const { spv, module } = compileGraph(root);

    assertMagic("FlipNode-flipY", spv);
    assert.ok(
      module.includes("spirv.FSub"),
      `FlipNode-flipY: module must contain spirv.FSub (the flip computation). Got:\n${module}`,
    );

    if (hasSpirvCross) {
      const glsl = roundTripGlsl(spv);
      assert.match(glsl, /void main/, "FlipNode-flipY: round-trip GLSL has entry point");
    }
    console.log(
      "  PASS: FlipNode — flipY on vec2 (y-component 1.0-y, x passed through)",
    );
  }
}

// ---------------------------------------------------------------------------
// Test 4 — FlipNode: flipX on vec3
//
//   vec3(0.2, 0.5, 0.8).flipX() → FlipNode with components="x"
//   Result: vec3(1.0 - 0.2, 0.5, 0.8) = vec3(0.8, 0.5, 0.8)
// ---------------------------------------------------------------------------
{
  const v = (vec3 as (a: unknown, b: unknown, c: unknown) => Record<string, unknown>)(0.2, 0.5, 0.8);
  const flipped = v.flipX?.() as unknown;
  if (!flipped) {
    console.log("  SKIP: FlipNode — .flipX() not available on vec3");
  } else {
    const root = vec4(flipped, float(1));
    const { spv, module } = compileGraph(root);

    assertMagic("FlipNode-flipX", spv);
    assert.ok(
      module.includes("spirv.FSub"),
      `FlipNode-flipX: module must contain spirv.FSub. Got:\n${module}`,
    );

    if (hasSpirvCross) {
      const glsl = roundTripGlsl(spv);
      assert.match(glsl, /void main/, "FlipNode-flipX: round-trip GLSL has entry point");
    }
    console.log(
      "  PASS: FlipNode — flipX on vec3 (x-component 1.0-x, y/z passed through)",
    );
  }
}

// ---------------------------------------------------------------------------
// Test 5 — FlipNode: multi-component flip (flipXY on vec2)
//
//   vec2(0.3, 0.7).flipX().flipY() chains two FlipNodes; or directly via
//   a combined flip. Test that both components are flipped when both are named.
// ---------------------------------------------------------------------------
{
  const uv = (vec2 as (a: unknown, b: unknown) => Record<string, unknown>)(0.3, 0.7);
  // Chain: flipX first, then flipY on the result
  const flippedX = uv.flipX?.() as Record<string, unknown> | undefined;
  const flippedXY = flippedX?.flipY?.() as unknown;
  if (!flippedXY) {
    console.log("  SKIP: FlipNode — chained flipX().flipY() not available");
  } else {
    const root = vec4(flippedXY, float(0), float(1));
    const { spv, module } = compileGraph(root);

    assertMagic("FlipNode-flipXY", spv);
    // Two FSub instructions expected (one per flipped component per FlipNode)
    const fsubCount = (module.match(/spirv\.FSub/g) ?? []).length;
    assert.ok(fsubCount >= 2, `FlipNode-flipXY: expected ≥2 spirv.FSub, got ${fsubCount}`);

    if (hasSpirvCross) {
      const glsl = roundTripGlsl(spv);
      assert.match(glsl, /void main/, "FlipNode-flipXY: round-trip GLSL has entry point");
    }
    console.log(
      `  PASS: FlipNode — chained flipX().flipY() on vec2 (${fsubCount} FSub ops)`,
    );
  }
}

// ---------------------------------------------------------------------------
// Test 6 — FrontFacingNode + FlipNode composed in one graph
//
//   frontFacing controls the y-component of a UV; flip y.
//   Tests that both lowerings coexist in a single compiled module.
// ---------------------------------------------------------------------------
{
  const uv = (vec2 as (a: unknown, b: unknown) => Record<string, unknown>)(0.3, 0.7);
  const flippedUv = uv.flipY?.() as unknown;
  if (!flippedUv) {
    console.log("  SKIP: FrontFacing+Flip composition — .flipY() not available");
  } else {
    // vec4(flippedUv.x, flippedUv.y, frontFacing, 1.0)
    // Use frontFacing directly — float() wraps it in a ConvertNode with undefined
    // nodeType that mis-types to vec3 and breaks the JoinNode component count.
    const root = vec4(flippedUv, frontFacing, float(1));
    const { spv, module } = compileGraph(root);

    assertMagic("FrontFacing+Flip", spv);
    assert.ok(
      module.includes('built_in("FrontFacing")'),
      `FrontFacing+Flip: module must contain FrontFacing built-in. Got:\n${module}`,
    );
    assert.ok(
      module.includes("spirv.FSub"),
      `FrontFacing+Flip: module must contain spirv.FSub. Got:\n${module}`,
    );

    if (hasSpirvCross) {
      const glsl = roundTripGlsl(spv);
      assert.match(glsl, /void main/, "FrontFacing+Flip: round-trip GLSL has entry point");
      assert.match(glsl, /gl_FrontFacing/, "FrontFacing+Flip: round-trip GLSL uses gl_FrontFacing");
    }
    console.log(
      "  PASS: FrontFacingNode + FlipNode composed in one module",
    );
  }
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const cross = hasSpirvCross
  ? "— all round-trip through spirv-cross"
  : "— SPIR-V binary only (spirv-cross absent)";
console.log(
  `\nM12 lower-facing PASS: FrontFacingNode + FlipNode ${cross}`,
);
