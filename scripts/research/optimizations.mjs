import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { readdirSync } from "node:fs";
import {
  transform,
  scratchElisionPass,
  hoistReusePass,
  inlinePass,
  loopBoundCachePass,
  loopUnrollPass,
  numericLoopVersioningPass,
  simplifyPass,
  shaderAotGatePass,
} from "../../packages/core/src/index.ts";
import { createStradaOracle } from "../../packages/oracle-strada/src/index.ts";
import {
  additionalCases,
  commandBufferSroaPass,
  intactPrototypesNote,
  needsIntactPrototypes,
  shapeStabilizationPass,
} from "./optimization-cases.mjs";
import { input as vectorInput, variants } from "./vector-workload.mjs";

function compile(code, passes) {
  return transform({ code, fileName: "example.ts" }, { createOracle: createStradaOracle, passes });
}
function example({
  id,
  title,
  pass,
  source,
  inputs,
  description,
  condition,
  impact,
  decisions = [pass.name],
}) {
  const result = compile(source, [pass]);
  for (const optimization of decisions) {
    assert.ok(
      result.decisions.some((row) => row.status === "applied" && row.optimization === optimization),
      id + " missing " + optimization,
    );
  }
  const display = execFileSync(
    resolve("node_modules/.bin/oxfmt"),
    ["--stdin-filepath=example.js"],
    {
      input: result.code,
      encoding: "utf8",
      timeout: 10000,
    },
  ).trimEnd();
  const original = new Function(stripTypeScriptTypes(source) + "\nreturn run;")();
  const optimized = new Function(result.code + "\nreturn run;")();
  const formatted = new Function(display + "\nreturn run;")();
  let observed;
  for (const args of inputs) {
    const expected = original(...args);
    observed = expected;
    assert.deepEqual(optimized(...args), expected, id + " parity");
    assert.deepEqual(formatted(...args), expected, id + " formatted parity");
  }
  return {
    id,
    title,
    pass: pass.name,
    description,
    condition: needsIntactPrototypes.has(pass) ? `${condition} ${intactPrototypesNote}` : condition,
    impact,
    input: source,
    output: display,
    result: `Node returned ${JSON.stringify(observed)} for run(${inputs.at(-1).join(", ")}).`,
    decisions: result.decisions
      .filter((row) => row.status === "applied")
      .map((row) => row.optimization),
  };
}

const staticVector = {
  input: vectorInput
    .slice(
      vectorInput.indexOf("      const a: vec4f"),
      vectorInput.indexOf("\n    }\n  }\n  return acc"),
    )
    .split("\n")
    .map((line) => line.replace(/^ {6}/, ""))
    .join("\n")
    .trim(),
  output: variants.hylo
    .slice(
      variants.hylo.indexOf("            let __hylo_s0_x"),
      variants.hylo.indexOf("\n        }\n    }\n    return acc"),
    )
    .split("\n")
    .map((line) =>
      line.replace(/^ {12}/, "").replaceAll(/, (__hylo_s\d+_[xyzw]) = /g, ",\n    $1 = "),
    )
    .join("\n")
    .trimEnd(),
};
assert.ok(
  staticVector.input.includes("const d: vec4f") && staticVector.input.includes("acc = acc"),
);
assert.ok(
  staticVector.output.includes("let __hylo_s3_x") && staticVector.output.includes("acc = acc"),
);
export const vectorExample = staticVector;
export const optimizationExamples = [
  example({
    id: "command-buffers",
    impact: "64 command records replaced with three field arrays in run(64).",
    title: "Scalar replacement of command buffers",
    pass: commandBufferSroaPass,
    description:
      "Game engines often queue work in records and drain the queue later. Hylo can split a private command buffer into arrays of individual fields, avoiding a new record for each command.",
    condition: "The buffer stays local and its commands are accessed through their fixed fields.",
    source: `interface Command {
  entity: number;
  kind: number;
  value: number;
}
function command(entity: number, kind: number, value: number): Command {
  return { entity, kind, value };
}
function run(count: number) {
  const commands: Command[] = [];
  for (let i = 0; i < count; i++) {
    commands.push(command(i, 1, 7));
  }
  let total = 0;
  for (let i = 0; i < commands.length; i++) {
    const item = commands[i]!;
    if (item.kind === 1) {
      total += item.entity * item.value;
    }
  }
  return total;
}`,
    inputs: [[0], [1], [64]],
  }),
  example({
    id: "scratch-reuse",
    impact: "131,072 temporary object constructions reduced to one scratch object in run(131072).",
    title: "Reuse temporary objects across iterations",
    pass: hoistReusePass,
    description:
      "When a helper only reads a temporary record during its call, Hylo can allocate one scratch object before the loop and overwrite its fields on each iteration.",
    condition: "The callee must not retain the object or observe its identity.",
    source: readFileSync("benchmarks/workloads/hoist-reuse/sim.ts", "utf8").trimEnd(),
    inputs: [[0], [1], [64], [131072]],
  }),
  example({
    id: "tuple-replacement",
    impact: "Tuple allocation replaced with two local variables.",
    title: "Scalar replacement of tuples",
    pass: scratchElisionPass,
    decisions: ["tuple-sroa"],
    description:
      "A local fixed-size tuple can use independent variables for its elements. Hylo removes the array and rewrites its indexed accesses.",
    condition: "The tuple must remain local and element access must use static indices.",
    source: `function run(x: number, y: number) {
  const point = [x, y];
  point[0] = point[0]! + 5;
  point[1] = point[1]! * 2;
  return point[0]! + point[1]! + point.length;
}`,
    inputs: [
      [0, 0],
      [-2, 7],
      [32, 9],
    ],
  }),
  example({
    id: "shape-stabilization",
    impact: "Three field initializations combined into one object literal.",
    title: "Initialize object shapes together",
    pass: shapeStabilizationPass,
    description:
      "Initialize fields together so a JavaScript engine can use a consistent object shape instead of encountering different sequences of property additions.",
    condition:
      "The change must preserve observable property access. The compiler checks that a conditional field is not reflectively observed.",
    source: `function run(x: number, light: boolean) {
  const color = {} as { r: number; g?: number; b: number };
  color.r = x;
  color.b = x * 2;
  if (light) color.g = x + 1;
  return color.r + color.b + (color.g ?? 0);
}`,
    inputs: [
      [4, false],
      [4, true],
      [16, true],
    ],
  }),
  example({
    id: "inlining",
    impact: "Two interpolation calls expanded into arithmetic.",
    title: "Function inlining",
    pass: inlinePass,
    description:
      "Move a small helper's arithmetic into its caller. The resulting expression can expose more opportunities for simplification.",
    condition: "Arguments and calls retain their original evaluation behavior.",
    source: `function interpolate(a: number, b: number, t: number) {
  return a + (b - a) * t;
}
function run(a: number, b: number) {
  const near = interpolate(a, b, 0.25);
  const far = interpolate(a, b, 0.75);
  return near * near + far * far;
}`,
    inputs: [
      [0, 1],
      [-5, 9],
      [6, 18],
    ],
  }),
  example({
    id: "loop-unrolling",
    impact: "Four iterations expanded with constant indices.",
    title: "Unroll small fixed loops",
    pass: loopUnrollPass,
    description:
      "Expand a short fixed-trip loop into its individual operations and substitute each constant index. This removes the loop-control work and exposes the individual expressions.",
    condition:
      "The trip count must be proven and small. Unsupported exits and index captures block the rewrite.",
    source: `function run(x: number) {
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    sum += (i + x) * (i + x);
  }
  return sum;
}`,
    inputs: [[0], [-3], [8]],
  }),
  example({
    id: "numeric-loop-versioning",
    impact: "One input check before the numeric loop.",
    title: "Specialize a numeric accumulation",
    pass: numericLoopVersioningPass,
    description:
      "The Static Hermes profile checks the inputs once. Numbers take a loop compiled to double arithmetic. Other values take the original loop, preserving JavaScript additions and conversions.",
    condition:
      "A local accumulator must immediately precede a counted loop. The update can use the index, accumulator, parameters and numeric literals. Calls and property reads keep the original loop.",
    source: `function run(count, scale, seed) {
  let total = seed;
  for (let i = 0; i < count; i++) total += i * scale;
  return total;
}`,
    inputs: [[3, 2, "start"], [0, 2, -1], [4, 1.5, 2]],
  }),
  example({
    id: "loop-bound-cache",
    impact: "The loop reads the array length once.",
    title: "Cache stable loop bounds",
    pass: loopBoundCachePass,
    description:
      "Read the length of a local array once before looping. The optimizer keeps the bound in a local variable.",
    condition: "The array must stay private and its length must remain stable throughout the loop.",
    source: `function run(scale: number) {
  const weights = [1, 2, 4, 8, 16];
  let total = 0;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i]!;
    total += w * w * scale;
  }
  return total;
}`,
    inputs: [[0], [-2], [3]],
  }),
  example({
    id: "simplification",
    impact:
      "Constant expressions folded, unused declaration removed, and immediate object read simplified.",
    title: "Constant folding, dead code and scalar reads",
    pass: simplifyPass,
    decisions: ["constant-fold", "dead-code-elimination", "return-local-scalarization"],
    description:
      "Simplify expressions with known values, remove unused pure declarations, and avoid creating an object solely to read one of its fields.",
    condition:
      "Unused expressions must be free of observable effects. The constant and property rules preserve evaluation semantics.",
    source: `function run() {
  const factor = (2 + 3) * 4;
  const unused = 5 * 8;
  const enabled = (2 < 3) === true;
  return enabled ? ({ x: factor + 2, y: 0 }).x : 0;
}`,
    inputs: [[]],
  }),
];

export const additionalOptimizationExamples = additionalCases.map(example);

const shaderInput = `import { MeshBasicNodeMaterial } from "three/webgpu";
import { mix, color, uv } from "three/tsl";
function buildMaterial() {
  const material = new MeshBasicNodeMaterial();
  material.colorNode = mix(
    color(0, 0, 1), color(1, 0, 0), uv().x
  );
  return material;
}
buildMaterial();`;
const shader = compile(shaderInput, [shaderAotGatePass]);
const gate = shader.decisions.find(
  (row) => row.optimization === "shader-aot-gate" && row.status === "applied",
);
assert.ok(gate, "Shader example must be eligible");
export const shaderExample = {
  id: "shader-eligibility",
  title: "Shader ahead-of-time eligibility",
  pass: shaderAotGatePass.name,
  description:
    "Find material graph assignments whose structure is invariant enough for the shader compiler to precompile them.",
  condition:
    "This is an analysis pass. It reports the eligibility decision while preserving the source. Baking and target emission happen in the shader compiler.",
  input: shaderInput,
  output: JSON.stringify(
    {
      optimization: gate.optimization,
      status: gate.status,
      slot: gate.evidence.slot,
      stage: gate.evidence.stage,
    },
    null,
    2,
  ),
  impact: "Fragment material graph eligible for baking.",
  result: "The eligibility pass recorded an applied decision for colorNode.",
  decisions: [gate.optimization],
};
// The catalog follows the actual exported pass implementations, including the
// shader eligibility analysis and suboperations of scratch elision and simplify.
assert.deepEqual(
  new Set(
    [...optimizationExamples, ...additionalOptimizationExamples, shaderExample].map(
      (example) => example.pass,
    ),
  ),
  new Set(
    readdirSync("packages/core/src/passes")
      .filter((file) => file.endsWith(".ts"))
      .map((file) => file.slice(0, -3)),
  ),
  "Document each pass in the optimizer catalog.",
);
if (import.meta.main) {
  for (const e of [...optimizationExamples, ...additionalOptimizationExamples, shaderExample])
    console.log(e.title + "\n" + e.output + "\n" + e.result + "\n");
}
