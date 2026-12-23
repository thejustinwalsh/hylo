// M4 integration test: the gate decision drives the route. Eligible -> AOT .spv;
// blocked -> runtime fallback (additive, never mis-emitted). Run: bun compile.test.ts
import assert from "node:assert/strict";
import { compileShader } from "./compile.ts";

const graph = { colorA: [0.1, 0.2, 0.9], colorB: [1.0, 0.45, 0.1] } as const;

// Eligible shader -> AOT path with valid SPIR-V and the native target fan-out.
const aot = compileShader({ eligible: true }, graph);
assert.equal(aot.route, "aot", "eligible shader should take the AOT route");
if (aot.route === "aot") {
  assert.ok(aot.spv.length >= 4, "AOT route should produce SPIR-V");
  const magic = new DataView(aot.spv.buffer, aot.spv.byteOffset, 4).getUint32(0, true);
  assert.equal(magic, 0x07230203, "AOT SPIR-V must have the correct magic word");
  // Every target gets a record even when a translator is missing.
  const targets = new Set(aot.artifacts.map((a) => a.target));
  assert.deepEqual(targets, new Set(["vulkan", "opengl", "webgl2", "directx", "metal"]));
  const vk = aot.artifacts.find((a) => a.target === "vulkan");
  assert.deepEqual(vk!.bytes, aot.spv, "vulkan artifact is the emitted .spv verbatim");
}

// Blocked shader -> runtime path, carrying the predicate, no SPIR-V emitted.
const rt = compileShader({ eligible: false, reason: "runtime value reaches build-time control flow" }, graph);
assert.equal(rt.route, "runtime", "blocked shader should fall back to the runtime path");
if (rt.route === "runtime") assert.match(rt.reason, /runtime value/, "runtime route should carry the blocking predicate");

console.log("M4 integration PASS: gate decision routes eligible→AOT(.spv), blocked→runtime");
