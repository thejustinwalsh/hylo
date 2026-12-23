import assert from "node:assert/strict";
import { test } from "node:test";
import { checkOutput, checkSynthetic } from "./check-synthetic.ts";

test("all ten inputs execute on Node and match their fixed results", () => {
  const results = checkSynthetic();
  assert.equal(results.length, 10);
  assert.equal(new Set(results).size, 10);
  assert(results.includes("fibonacci fib(40):102334155"));
  assert(results.includes("array_write checksum:9999999"));
});

test("elapsed time and platform line endings do not affect the result", () => {
  const first = checkOutput("accumulate", "accumulate:0\nsum:49950000000\n");
  const second = checkOutput("accumulate", "accumulate:987654\r\nsum:49950000000\r\n");
  assert.equal(first, "accumulate sum:49950000000");
  assert.equal(first, second);
});

test("reject a wrong final digit, wrong label, missing output and unexpected extra lines", () => {
  const correct = "sum:2.5507960482823666";
  for (const output of [
    "loop_data_dependent:1\nsum:2.5507960482823665",
    "loop_overhead:1\n" + correct,
    "loop_data_dependent:1:extra\n" + correct,
    "loop_data_dependent:1\n",
    "loop_data_dependent:1\n" + correct + "\nextra",
  ]) {
    assert.throws(() => checkOutput("loop_data_dependent", output));
  }
});
