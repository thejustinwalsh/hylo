import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { scratchElisionPass } from "../../packages/core/src/index.ts";
import { hyloBun } from "../../packages/plugin-bun/src/index.ts";

const entry = "benchmarks/workloads/simd-vec4f/sim.ts";
let eliminated = 0;
const result = await Bun.build({
  entrypoints: [entry],
  target: "node",
  format: "esm",
  plugins: [
    hyloBun({
      passes: [scratchElisionPass],
      onDecisions: (_, rows) => {
        eliminated += rows.filter(
          (row) => row.optimization === "scratch-elision" && row.status === "applied",
        ).length;
      },
    }),
  ],
});
if (!result.success) throw new AggregateError(result.logs, "Build failed");
assert.equal(eliminated, 4);
const bundle = await result.outputs[0]!.text();
assert.ok(bundle.includes("__hylo_s0_x"));
const reference = execFileSync(
  "node",
  [
    "--input-type=module",
    "-e",
    "import {runSimdVec4f} from './" + entry + "'; console.log(runSimdVec4f());",
  ],
  { encoding: "utf8", timeout: 5000 },
);
const actual = execFileSync("node", ["--input-type=module", "-"], {
  input: bundle + "\nconsole.log(runSimdVec4f());\n",
  encoding: "utf8",
  timeout: 5000,
});
assert.equal(actual.trim(), reference.trim());
console.log("scratch-elision applied at " + eliminated + " vector object sites");
console.log("Node source and optimized bundle: " + actual.trim());
