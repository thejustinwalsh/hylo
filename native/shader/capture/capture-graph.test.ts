// M7 end-to-end: a real three.js TSL graph, captured headless in bun, all the way to a
// precompiled artifact the runtime resolver binds by graph key. No browser, no fakes for
// the graph — this is an actual built node tree. Chain:
//   build TSL graph → captureGraph → coverage verdict → emit SPIR-V → fan-out → manifest
//   (keyed by the REAL captured graphKey) → resolver.byGraphKey() returns the artifact.
// Plus the negative: a graph using an unmapped op (dFdx) is judged non-emittable → runtime.
// Run: bun native/shader/capture/capture-graph.test.ts
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CapturedShader, captureGraph, captureMaterial, coverageVerdict, resolveNode } from "./capture-graph.ts";
import { emitFragmentSpirv } from "../m2/emit-spirv.ts";
import { serializeSpirvText } from "../m2/serialize.ts";
import { buildShaderManifest } from "../runtime/build-shaders.ts";
import { ShaderResolver } from "../runtime/resolver.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, (...a: unknown[]) => unknown>;
const { color, float, mix, vec4, uv, dFdx } = TSL as unknown as {
  color: (r: number, g: number, b: number) => unknown;
  float: (n: number) => unknown;
  mix: (a: unknown, b: unknown, t: unknown) => unknown;
  vec4: (a: unknown, b: unknown) => { traverse(cb: (n: unknown) => void): void; getCacheKey(f?: boolean): unknown; type: string };
  uv: () => { x: unknown };
  dFdx?: (a: unknown) => unknown;
};

// The verified-node set the verdict grades against — straight from the live coverage matrix.
const matrix = JSON.parse(readFileSync(join(import.meta.dir, "..", "coverage", "coverage.json"), "utf8")) as {
  entries: { name: string; status: string }[];
};
const verified = new Set(matrix.entries.filter((e) => e.status === "verified").map((e) => e.name));

// --- Capture a real mix-gradient material graph ---
const colorA: readonly [number, number, number] = [0.1, 0.2, 0.9];
const colorB: readonly [number, number, number] = [1.0, 0.45, 0.1];
const root = vec4(mix(color(...colorA), color(...colorB), (uv() as { x: unknown }).x), float(1));

const captured: CapturedShader = captureGraph(root as never, "fragment");

assert.ok(captured.graphKey.length > 0, "captured a non-empty graph cache key");
assert.equal(captured.stage, "fragment");
// The value ops three.js actually built: mix (MathNode) and vec4 (JoinNode constructor).
assert.ok(captured.ops.includes("mix"), `expected mix in ops, got [${captured.ops}]`);
assert.ok(captured.ops.includes("vec4"), `expected vec4 in ops, got [${captured.ops}]`);
// uv is an engine input (AttributeNode), not a value op to emit.
assert.ok(captured.inputs.length >= 1, "captured at least one engine input (the uv attribute)");
// captureMaterial reaches the same graph via a material's colorNode.
const viaMaterial = captureMaterial({ colorNode: root as never });
assert.equal(viaMaterial[0]!.graphKey, captured.graphKey, "captureMaterial(colorNode) matches captureGraph(root)");

// --- Coverage verdict: this graph is fully covered → emittable ---
const verdict = coverageVerdict(captured, verified);
assert.equal(verdict.emittable, true, `mix-gradient should be emittable; uncovered=[${verdict.uncovered}] unknown=[${verdict.unknownTypes}]`);

// --- Negative: a graph using an unmapped op (dFdx) is not emittable → runtime path ---
if (dFdx) {
  const branched = vec4(dFdx(mix(color(...colorA), color(...colorB), (uv() as { x: unknown }).x)), float(1));
  const cap2 = captureGraph(branched as never, "fragment");
  const v2 = coverageVerdict(cap2, verified);
  assert.equal(v2.emittable, false, "a graph using unmapped dFdx must not be emittable");
  assert.ok(cap2.ops.includes("dFdx"), "dFdx surfaced as a value op");
  assert.ok(v2.uncovered.includes("dFdx"), "dFdx reported as uncovered");
}

// resolveNode classifies the discriminated node classes correctly.
assert.equal(resolveNode({ type: "MathNode", method: "sin", getCacheKey: () => 0, traverse: () => {} }).name, "sin");
assert.equal(resolveNode({ type: "OperatorNode", op: "+", getCacheKey: () => 0, traverse: () => {} }).name, "add");
assert.equal(resolveNode({ type: "FooBarNode", getCacheKey: () => 0, traverse: () => {} }).kind, "unknown");

// --- End-to-end: real captured graphKey → emit → fan-out → manifest → resolver binds it ---
const outDir = mkdtempSync(join(tmpdir(), "hylo-capture-e2e-"));
try {
  const spv = serializeSpirvText(emitFragmentSpirv({ colorA, colorB }));
  const { manifestPath } = buildShaderManifest(
    [{ graphKey: captured.graphKey, stage: "fragment", generatedSource: `/* captured ${captured.graphKey} */`, spv, name: "GradientMaterial" }],
    outDir,
  );
  const resolver = ShaderResolver.fromManifestFile(manifestPath, "vulkan");
  const bound = resolver.byGraphKey(captured.graphKey, "fragment");
  assert.ok(bound, "resolver binds the precompiled artifact by the REAL captured graph key");
  assert.equal(new DataView(bound!.bytes.buffer, bound!.bytes.byteOffset, 4).getUint32(0, true), 0x07230203, "bound bytes are valid SPIR-V");

  console.log("M7 capture PASS: live three.js graph → capture → verdict(emittable) → emit → manifest → resolver binds by graphKey");
  console.log(`  graphKey=${captured.graphKey}  ops=[${captured.ops}]  inputs=[${captured.inputs}]  nodes=${captured.nodes.length}`);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
