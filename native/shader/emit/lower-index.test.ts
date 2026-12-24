// M12 — vertex and instance index built-ins.
//
// A fragment module refuses an IndexNode, because the index exists only in the
// vertex stage. The lowering itself is checked against a vertex context: each
// scope must read its own built-in, and "draw" has no lowering.
//
// Run: bun native/shader/emit/lower-index.test.ts

// Registration side-effect MUST come first so REGISTRY has the new entries
// before composeFragment (which imports lower.ts's REGISTRY by reference) runs.
import "./lower-index.ts";

import assert from "node:assert/strict";
import { materialize } from "./materialize.ts";
import { captureIr, type IrNode } from "./capture-ir.ts";
import { composeFragment } from "./compose.ts";
import { REGISTRY, UnsupportedShader, type EmitCtx } from "./lower.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, unknown>;
const { instanceIndex, vertexIndex, drawIndex, vec4, float } = TSL as unknown as {
  instanceIndex: unknown;
  vertexIndex: unknown;
  drawIndex: unknown;
  vec4: (...args: unknown[]) => unknown;
  float: (v: number) => unknown;
};

const capture = (index: unknown) =>
  captureIr(materialize(vec4(index, float(0), float(0), float(1)) as never));
const indexNode = (index: unknown): IrNode => {
  const node = [...capture(index).nodes.values()].find(({ type }) => type === "IndexNode");
  assert.ok(node, "the graph has an IndexNode");
  return node;
};

function vertexContext(): EmitCtx {
  let counter = 0;
  const unused = () => {
    throw new Error("not used by the index lowering");
  };
  return {
    stage: "vertex",
    globals: [],
    preamble: [],
    body: [],
    fresh: () => `%v${counter++}`,
    uvInput: unused,
    attrInput: unused,
    uniform: unused,
  };
}

// The capture keeps the scope, which the lowering needs to choose a built-in.
assert.equal(indexNode(vertexIndex).scope, "vertex");
assert.equal(indexNode(instanceIndex).scope, "instance");
assert.equal(indexNode(drawIndex).scope, "draw");
console.log("  PASS: the captured IndexNode keeps its scope");

// A fragment module has no index to read.
for (const [name, index] of Object.entries({ vertexIndex, instanceIndex, drawIndex })) {
  assert.throws(() => composeFragment(capture(index)), UnsupportedShader, name);
}
console.log("  PASS: a fragment module refuses vertexIndex, instanceIndex and drawIndex");

// In a vertex stage each scope reads its own built-in.
for (const [index, builtIn, other] of [
  [vertexIndex, "VertexIndex", "InstanceIndex"],
  [instanceIndex, "InstanceIndex", "VertexIndex"],
] as const) {
  const ctx = vertexContext();
  const value = REGISTRY.IndexNode!(indexNode(index), [], ctx);
  assert.equal(value.ty, "f32");
  const module = [...ctx.globals, ...ctx.preamble, ...ctx.body].join("\n");
  assert.ok(module.includes(`built_in("${builtIn}")`), `${builtIn} is declared`);
  assert.ok(!module.includes(other), `${other} is not read`);
  assert.ok(module.includes("ConvertSToF"), "the index is converted to f32");
}
console.log("  PASS: vertex scope reads VertexIndex and instance scope reads InstanceIndex");

// Two uses in one module declare each built-in once, and both scopes can be used together.
{
  const ctx = vertexContext();
  REGISTRY.IndexNode!(indexNode(instanceIndex), [], ctx);
  REGISTRY.IndexNode!(indexNode(instanceIndex), [], ctx);
  REGISTRY.IndexNode!(indexNode(vertexIndex), [], ctx);
  assert.equal(ctx.globals.filter((line) => line.includes("InstanceIndex")).length, 1);
  assert.equal(ctx.globals.filter((line) => line.includes("VertexIndex")).length, 1);
  assert.equal(ctx.body.length, 3);
}
console.log("  PASS: each built-in is declared once");

assert.throws(
  () => REGISTRY.IndexNode!(indexNode(drawIndex), [], vertexContext()),
  UnsupportedShader,
);
console.log("  PASS: the draw index is refused in every stage");

console.log("\nM12 lower-index PASS: IndexNode by scope, refused outside the vertex stage");
