// M12 — vertex/instance index built-in lowerings, end to end.
//
// Registered type under test:
//   IndexNode → VertexIndex built-in (i32 Input) → ConvertSToF → f32
//
// For each covered case:
//   1. Build a TSL graph that uses the index node.
//   2. materialize → captureIr → composeFragment → serializeSpirvText.
//   3. Assert valid SPIR-V magic word (0x07230203).
//   4. Round-trip through spirv-cross; assert void main is present.
//
// Scope caveat documented in lower-index.ts: captureIr drops `.scope`, so
// `instanceIndex` and `vertexIndex` both lower as VertexIndex. The tests
// exercise both TSL accessors and verify that the emitted module contains
// the VertexIndex built-in and a ConvertSToF instruction in both cases.
//
// The single-decl invariant test confirms that two uses of instanceIndex in
// one graph produce exactly one @vertexIndex GlobalVariable declaration.
//
// The GLSL round trip runs when spirv-cross is on PATH.
// Run: bun native/shader/emit/lower-index.test.ts

// Registration side-effect MUST come first so REGISTRY has the new entries
// before composeFragment (which imports lower.ts's REGISTRY by reference) runs.
import "./lower-index.ts";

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
  instanceIndex,
  vertexIndex,
  vec4,
  float,
} = TSL as unknown as {
  instanceIndex: unknown;
  vertexIndex: unknown;
  vec4: (...args: unknown[]) => unknown;
  float: (v: number) => unknown;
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
  const tmp = mkdtempSync(join(tmpdir(), "hylo-lidx-"));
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
// Test 1 — instanceIndex: IndexNode → VertexIndex built-in → f32
//
//   instanceIndex is nodeType:"uint", scope:"instance" — captured as IndexNode.
//   We output it as the red channel: vec4(float(instanceIndex), 0, 0, 1).
//
//   Expected module tokens:
//     built_in("VertexIndex")   — the GlobalVariable declaration
//     ConvertSToF               — the i32→f32 conversion
// ---------------------------------------------------------------------------
{
  // instanceIndex has nodeType "uint" — we use it directly as the red channel
  // by constructing vec4(ii, 0, 0, 1). float() wraps it for the constructor.
  const root = vec4(instanceIndex, float(0), float(0), float(1));
  const { spv, module } = compileGraph(root);

  assertMagic("instanceIndex", spv);
  assert.ok(
    module.includes('built_in("VertexIndex")'),
    "instanceIndex: module must contain VertexIndex built-in (scope not captured, defaults to VertexIndex)",
  );
  assert.ok(
    module.includes("ConvertSToF"),
    "instanceIndex: module must contain ConvertSToF (i32 → f32)",
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl(spv);
    assert.match(glsl, /void main/, "instanceIndex: round-trip GLSL has entry point");
  }
  console.log("  PASS: instanceIndex (IndexNode → VertexIndex built-in → ConvertSToF → f32)");
}

// ---------------------------------------------------------------------------
// Test 2 — vertexIndex: IndexNode → VertexIndex built-in → f32
//
//   vertexIndex is nodeType:"uint", scope:"vertex" — also captured as IndexNode.
//   Same lowering path as instanceIndex (scope not in IrNode).
// ---------------------------------------------------------------------------
{
  const root = vec4(vertexIndex, float(0), float(0), float(1));
  const { spv, module } = compileGraph(root);

  assertMagic("vertexIndex", spv);
  assert.ok(
    module.includes('built_in("VertexIndex")'),
    "vertexIndex: module must contain VertexIndex built-in",
  );
  assert.ok(
    module.includes("ConvertSToF"),
    "vertexIndex: module must contain ConvertSToF",
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl(spv);
    assert.match(glsl, /void main/, "vertexIndex: round-trip GLSL has entry point");
    // spirv-cross emits gl_VertexID (GLSL 450 alias) for the VertexIndex built-in;
    // it appears inside a uint(gl_VertexID) cast or inline — either way the token is present.
    assert.match(
      glsl,
      /gl_VertexID/,
      "vertexIndex: round-trip GLSL uses gl_VertexID (spirv-cross alias for VertexIndex)",
    );
  }
  console.log("  PASS: vertexIndex (IndexNode → VertexIndex built-in → ConvertSToF → f32)");
}

// ---------------------------------------------------------------------------
// Test 3 — instanceIndex used TWICE: single-decl invariant for @vertexIndex
//
//   Two separate component accesses that both need the index value should
//   produce exactly one @vertexIndex GlobalVariable declaration. A duplicate
//   would cause a MLIR redefinition error in serializeSpirvText, so passing
//   serialize is already a proof; the explicit count check is belt-and-suspenders.
// ---------------------------------------------------------------------------
{
  // Use instanceIndex for both red and green channels.
  // The same TSL node id is reused — compose deduplicates at the IR level —
  // but the WeakMap guard ensures single-decl even if distinct IndexNode
  // instances with the same scope were somehow composed together.
  const root = vec4(instanceIndex, instanceIndex, float(0), float(1));
  const { spv, module } = compileGraph(root);

  assertMagic("instanceIndex-double", spv);

  const viDeclCount = (module.match(/@vertexIndex\s+built_in/g) ?? []).length;
  assert.equal(
    viDeclCount,
    1,
    `instanceIndex-double: @vertexIndex declared ${viDeclCount} times, want exactly 1`,
  );

  if (hasSpirvCross) {
    const glsl = roundTripGlsl(spv);
    assert.match(glsl, /void main/, "instanceIndex-double: round-trip GLSL has entry point");
  }
  console.log("  PASS: instanceIndex used twice — single @vertexIndex declaration confirmed");
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const cross = hasSpirvCross
  ? "— all round-trip through spirv-cross"
  : "— SPIR-V binary only (spirv-cross absent)";
console.log(
  `\nM12 lower-index PASS: IndexNode (VertexIndex built-in) ${cross}`,
);
