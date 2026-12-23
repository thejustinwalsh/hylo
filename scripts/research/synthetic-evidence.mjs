// Record exact reference outputs from the public synthetic workloads using Node.
import assert from "node:assert/strict";
import { checkOutput, checkSynthetic } from "../../benchmarks/check-synthetic.ts";

const results = checkSynthetic();
assert.equal(results.length, 10);
const malformed = [
  "loop_data_dependent:1\nsum:2.5507960482823665",
  "loop_overhead:1\nsum:2.5507960482823666",
  "loop_data_dependent:1\n",
  "loop_data_dependent:1\nsum:2.5507960482823666\nextra",
];
let rejected = 0;
for (const output of malformed) {
  assert.throws(() => checkOutput("loop_data_dependent", output));
  rejected++;
}
console.log(
  JSON.stringify(
    {
      node: process.version,
      workloads: results,
      malformedOutputsRejected: rejected,
    },
    null,
    2,
  ),
);
