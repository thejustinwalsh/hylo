// M5: the SPIR-V hub fans one AOT .spv out to every native target. This test holds
// the contract: one validated SPIR-V binary in, a labelled artifact per format out —
// Vulkan/SPIR-V (direct), OpenGL/GLSL, WebGL2/GLSL (ESSL 300),
// DirectX/HLSL (standalone, the Windows-portable source, kept like GLSL), DirectX/DXIL
// (compiled, unsigned off-Windows), Metal/MSL — each present or rails-only (toolchain
// absent) but never silently wrong.
// Run: bun fanout.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fanOut } from "./fanout.ts";
import { serializeSpirvText } from "./m2/serialize.ts";

const spv = serializeSpirvText(readFileSync(`${import.meta.dir}/m2/minimal.expected.mlir`, "utf8"));
const result = fanOut(spv);

// The hub validates its input before fanning out — a bad .spv must not reach a target.
assert.equal(result.spvValid, true, "the serialized gradient should validate");

// Note: opengl and webgl2 both carry format "glsl", so byFormat("glsl") resolves to
// opengl (pushed first). Look up the ESSL variant by target, not format.
const byFormat = (f: string) => result.artifacts.find((a) => a.format === f);

// Vulkan takes the SPIR-V binary directly — no transform, byte-identical to the input.
const vk = byFormat("spirv");
assert.ok(vk?.available, "vulkan/spirv target should be available");
assert.equal(vk!.target, "vulkan");
assert.deepEqual(vk!.bytes, spv, "vulkan artifact is the .spv verbatim");

// Confirm every optional target reports its actual tool availability.
const cross = Bun.which("spirv-cross") !== null;
for (const target of ["opengl", "webgl2", "metal", "directx"]) {
  const source = result.artifacts.find((a) => a.target === target && a.format !== "dxil");
  assert.equal(source?.available, cross, `${target} follows spirv-cross availability`);
  if (!cross) {
    assert.equal(source?.source, undefined);
    assert.match(source?.note ?? "", /spirv-cross/);
  }
}

if (cross) {
  // OpenGL: SPIRV-Cross → GLSL. The mix() the gradient is built from must survive.
  const gl = byFormat("glsl");
  assert.ok(gl?.available, "opengl/glsl target should be available (spirv-cross present)");
  assert.equal(gl!.target, "opengl");
  assert.match(gl!.source!, /void main/, "GLSL has an entry point");
  assert.match(gl!.source!, /mix\(/, "GLSL preserves the mix() operation");

  // DirectX HLSL is a STANDALONE artifact, kept like GLSL — it is the portable, Windows-
  // targetable source, not a throwaway intermediate. Present whenever spirv-cross is.
  const hlsl = byFormat("hlsl");
  assert.ok(hlsl?.available, "directx/hlsl is a standalone artifact (spirv-cross present)");
  assert.equal(hlsl!.target, "directx");
  assert.match(
    hlsl!.source!,
    /SPIRV_Cross_Output|fragColor/,
    "HLSL has the fragment output struct",
  );
}

// DirectX DXIL is a SEPARATE artifact compiled from that HLSL by dxc. Present iff dxc
// resolves (vendored or on PATH); off Windows it is UNSIGNED (signed:false) — D3D12
// retail rejects it, dev-mode accepts it. Absent → rails (available:false + note saying why).
const dxil = byFormat("dxil");
assert.ok(dxil, "directx/dxil target is always listed (artifact or rails)");
assert.equal(dxil!.target, "directx");
if (!cross) assert.equal(dxil.available, false, "without HLSL the DXIL step cannot run");
if (dxil!.available) {
  assert.ok(dxil!.bytes && dxil!.bytes.length >= 4, "DXIL blob is non-trivial when produced");
  // DXIL produced anywhere but Windows is unsigned; the rail must say so, never imply ship-ready.
  if (process.platform !== "win32") {
    assert.equal(dxil!.signed, false, "off-Windows DXIL must be marked unsigned");
    assert.match(
      dxil!.note ?? "",
      /unsign|sign|windows/i,
      "unsigned DXIL must note the Windows signing requirement",
    );
  }
} else {
  assert.match(
    dxil!.note ?? "",
    /dxc/i,
    "absent DXIL must say why (no dxc) — rails, not a silent gap",
  );
}

// WebGL2 uses ESSL 300 (#version 300 es).
// Both opengl and webgl2 use format "glsl", so look up webgl2 by TARGET, not format.
const webgl2 = result.artifacts.find((a) => a.target === "webgl2");
assert.ok(webgl2, "webgl2 target should be present");
if (webgl2!.available) {
  assert.match(webgl2!.source!, /#version 300 es/, "webgl2 source is ESSL 300");
  assert.match(webgl2!.source!, /mix\(/, "webgl2 ESSL preserves the mix() operation");
}

// Metal: SPIRV-Cross → MSL. mix() survives here too.
if (cross) {
  const mtl = byFormat("msl");
  assert.ok(mtl?.available, "metal/msl target should be available (spirv-cross present)");
  assert.equal(mtl!.target, "metal");
  assert.match(mtl!.source!, /mix\(/, "MSL preserves the mix() operation");
}

// A malformed binary must fail closed — invalid input, no artifacts emitted.
const bad = fanOut(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
assert.equal(bad.spvValid, false, "garbage input must not validate");
assert.equal(bad.artifacts.length, 0, "invalid SPIR-V yields no artifacts (fail closed)");

// A correct magic word alone cannot demonstrate that the module is complete.
assert.deepEqual(fanOut(spv.subarray(0, 5)), { spvValid: false, artifacts: [] });
if (Bun.which("spirv-val")) {
  assert.deepEqual(fanOut(spv.subarray(0, 4)), { spvValid: false, artifacts: [] });
}

console.log(
  `M5 fan-out PASS: ${result.artifacts.filter((a) => a.available).length}/${result.artifacts.length} outputs available`,
);
for (const a of result.artifacts) {
  const size = a.bytes ? `${a.bytes.length}b` : a.source ? `${a.source.length} chars` : "—";
  console.log(
    `  ${a.target.padEnd(8)} ${a.format.padEnd(6)} ${a.available ? "✓" : "rails"} ${size}${a.note ? `  (${a.note})` : ""}`,
  );
}
