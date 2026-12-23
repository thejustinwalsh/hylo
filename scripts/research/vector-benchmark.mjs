import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import {
  expected,
  count,
  iterations,
  objectConstructions,
  variants,
  digests,
} from "./vector-workload.mjs";

assert.equal(process.release.name, "node", "Use Node for the JavaScript reference.");
const pairs = 6;
const warmup = 20;
const samples = 12;
const callsPerSample = 8;
const results = { original: [], hylo: [] };
const dir = mkdtempSync(join(tmpdir(), "hylo-vector-"));
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
try {
  for (const [key, code] of Object.entries(variants)) {
    writeFileSync(
      join(dir, key + ".mjs"),
      code +
        `
const expected = ${expected};
let total = 0;
const times = [];
function repeat(n) {
  for(let i=0;i<n;i++){
    const value = runSimdVec4f();
    if (value !== expected) throw Error("Vector result drift: " + value);
    total += value;
  }
}
repeat(${warmup});
for(let i=0;i<${samples};i++){
  const start=performance.now();
  repeat(${callsPerSample});
  times.push((performance.now()-start)/${callsPerSample});
}
console.log(JSON.stringify({times,total}));
`,
    );
  }
  // Each variant gets its own process and JIT state. Alternate the execution order.
  for (let pair = 0; pair < pairs; pair++) {
    for (const key of pair % 2 === 0 ? ["original", "hylo"] : ["hylo", "original"]) {
      const result = JSON.parse(
        execFileSync(process.execPath, [join(dir, key + ".mjs")], {
          encoding: "utf8",
          timeout: 30000,
        }),
      );
      assert.equal(result.times.length, samples);
      assert.ok(result.times.every((time) => Number.isFinite(time) && time > 0));
      results[key].push(result);
    }
  }
  assert.ok(
    [...results.original, ...results.hylo].every((row) => row.total === results.original[0].total),
  );
  const medians = Object.fromEntries(
    Object.entries(results).map(([key, runs]) => [key, median(runs.flatMap((run) => run.times))]),
  );
  console.log(
    JSON.stringify(
      {
        workload: { count, iterations, objectConstructions, expected },
        digests,
        environment: {
          cpu: cpus()[0]?.model ?? "unknown",
          platform: platform(),
          release: release(),
          arch: arch(),
          node: process.version,
          v8: process.versions.v8,
        },
        method: { pairs, warmup, samples, callsPerSample },
        medians,
        speedup: medians.original / medians.hylo,
        runs: results,
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
