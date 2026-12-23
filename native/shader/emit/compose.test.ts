// M12 — the general emitter, end to end on a real TSL graph. Build a TSL material graph,
// capture its full DAG, compose it via the lowering registry (no hand-written per-graph
// emitter), serialize through the shim, and assert it round-trips to GLSL with the right
// operation. Pixel comparisons require a separate renderer.
// Run: bun native/shader/emit/compose.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureIr } from "./capture-ir.ts";
import { composeFragment } from "./compose.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, (...a: unknown[]) => unknown>;
const { color, float, mix, vec4, uv } = TSL as unknown as {
  color: (r: number, g: number, b: number) => unknown;
  float: (n: number) => unknown;
  mix: (a: unknown, b: unknown, t: unknown) => unknown;
  vec4: (a: unknown, b: unknown) => unknown;
  uv: () => { x: unknown };
};

// A real TSL material graph (the mix gradient) — built, then walked, never hand-emitted.
const root = vec4(mix(color(0.1, 0.2, 0.9), color(1.0, 0.45, 0.1), (uv() as { x: unknown }).x), float(1));

const ir = captureIr(root as never);
assert.ok(ir.nodes.size >= 8, "captured the full graph DAG");

const { module, rootType } = composeFragment(ir);
assert.equal(rootType, "vec4", "the gradient root composes to a vec4");

const spv = serializeSpirvText(module);
assert.equal(new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true), 0x07230203, "general-emitted module serializes to valid SPIR-V");

// Round-trip the graph-derived shader; the mix the graph was built from must survive.
const tmp = mkdtempSync(join(tmpdir(), "hylo-compose-"));
try {
  const spvPath = join(tmp, "general.spv");
  writeFileSync(spvPath, spv);
  const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
  assert.match(glsl, /void main/, "round-trip GLSL has an entry point");
  assert.match(glsl, /mix\(/, "the graph's mix() survives the general-emitted shader");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`M12 compose PASS: captured TSL graph (${ir.nodes.size} nodes) → general emitter → valid SPIR-V; mix survives the round-trip`);
