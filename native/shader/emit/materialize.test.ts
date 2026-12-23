// M12 — materialization: lazy TSL accessors decompose into concrete, traversable nodes.
// positionWorld must reveal its modelWorldMatrix * positionLocal computation; an accessor we
// can't materialize must degrade to an opaque wrapper (→ runtime path), never crash.
// Run: bun native/shader/emit/materialize.test.ts
import assert from "node:assert/strict";
import { materialize } from "./materialize.ts";
import { captureIr } from "./capture-ir.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, unknown>;

function typesOf(name: string): { count: number; types: Set<string>; ops: Set<string> } {
  const ir = captureIr(materialize(TSL[name] as never, TSL));
  const types = new Set<string>();
  const ops = new Set<string>();
  for (const [, n] of ir.nodes) {
    types.add(n.type);
    if (n.method) ops.add(n.method);
    if (n.op) ops.add(n.op);
  }
  return { count: ir.nodes.size, types, ops };
}

// positionWorld materializes to its real computation: an OperatorNode (*) of a ModelNode
// (worldMatrix uniform) and the position attribute — fully concrete, no opaque wrapper.
const pw = typesOf("positionWorld");
assert.ok(pw.count >= 8, `positionWorld materializes to a real subgraph (got ${pw.count} nodes)`);
assert.ok(pw.types.has("OperatorNode") && pw.ops.has("*"), "positionWorld reveals its matrix-multiply");
assert.ok(pw.types.has("ModelNode"), "positionWorld reveals the model matrix uniform");
assert.ok(pw.types.has("AttributeNode"), "positionWorld reveals the position attribute");
assert.ok(!pw.types.has("ShaderCallNodeInternal"), "positionWorld fully materialized — no opaque wrapper left");

// normalView now fully materializes: it resolves via transformNormalToView(normalLocal) to a
// modelNormalMatrix (mat3 UniformNode) * normalLocal (AttributeNode) multiply, then a
// cameraViewMatrix.transformDirection to view space. No ShaderCallNodeInternal wrapper remains.
const nv = typesOf("normalView");
assert.ok(!nv.types.has("ShaderCallNodeInternal"), `normalView fully materializes — no opaque wrapper left (got types: ${[...nv.types].toSorted().join(", ")})`);
assert.ok(nv.count >= 8, `normalView materializes to a real subgraph (got ${nv.count} nodes)`);
assert.ok(nv.types.has("OperatorNode") && nv.ops.has("*"), "normalView reveals its matrix-multiply (modelNormalMatrix * normalLocal)");
assert.ok(nv.types.has("AttributeNode"), "normalView reveals the normal attribute");
assert.ok(nv.types.has("UniformNode"), "normalView reveals the modelNormalMatrix uniform (mat3)");

// An accessor whose jsFunc needs builder surface we genuinely can't stub must still degrade
// safely: it stays an opaque wrapper so the shader falls back to the runtime path (never wrong).
// (No known TSL built-in triggers this with the current builder, but the resilience path is kept.)

console.log(`M12 materialize PASS: positionWorld → ${pw.count} concrete nodes (mat4 matrix-mul revealed); normalView → ${nv.count} concrete nodes (mat3 normal-matrix mul revealed)`);
console.log(`  normalView types: ${[...nv.types].toSorted().join(", ")}`);
console.log(`  normalView ops: ${[...nv.ops].toSorted().join(", ")}`);
