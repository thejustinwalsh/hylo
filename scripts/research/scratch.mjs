import assert from "node:assert/strict";

import { stripTypeScriptTypes } from "node:module";
import { transform, scratchElisionPass } from "../../packages/core/src/index.ts";
import { createStradaOracle } from "../../packages/oracle-strada/src/index.ts";

const fileName = "step.ts";
const samples = [[3, 4], [3, 3], []];

// Execute only the two fixed examples and the compiler's output in Node.
function run(code, xs) {
  const step = new Function(code + "\nreturn step;")();
  const log = [];
  const value = step([...xs], log);
  return { value, log, distinctObjects: new Set(log).size };
}

function measure(expose) {
  const input = [
    "function step(xs: number[], log: object[]) {",
    "  let sum = 0;",
    "  for (const x of xs) {",
    "    const d = { dx: -x };",
    ...(expose ? ["    log.push(d);"] : []),
    "    sum += d.dx * d.dx;",
    "  }",
    "  return sum;",
    "}",
  ].join("\n");
  const output = transform(
    { code: input, fileName },
    { createOracle: createStradaOracle, passes: [scratchElisionPass] },
  );
  assert.equal(output.decisions.length, 1);
  const [decision] = output.decisions;
  assert.equal(decision.optimization, "scratch-elision");
  assert.equal(decision.status, expose ? "skipped" : "applied");
  assert.equal(output.code.includes("const d = { dx: -x };"), expose);
  assert.equal(output.code.includes("let __hylo_s0_dx = -x;"), !expose);
  const source = stripTypeScriptTypes(input);
  const results = samples.map((xs) => {
    const before = run(source, xs);
    const after = run(output.code, xs);
    assert.deepEqual(before, after);
    assert.equal(
      before.value,
      xs.reduce((sum, x) => sum + x * x, 0),
    );
    assert.deepEqual(before.log, expose ? xs.map((x) => ({ dx: -x })) : []);
    assert.equal(before.distinctObjects, expose ? xs.length : 0);
    return { xs, before, after };
  });
  return { input, output: output.code, decision, results };
}

export const scratch = { local: measure(false), exposed: measure(true) };
if (import.meta.main) {
  for (const { input, output, decision, results } of Object.values(scratch)) {
    console.log(input, "\n", output, decision.status, decision.proof.blockingPredicate ?? "");
    console.log(results);
  }
}
