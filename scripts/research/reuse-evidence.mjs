import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { workload, digests } from "./reuse-workload.mjs";
export const reuseEvidencePath = "benchmarks/workloads/hoist-reuse/gc-reference.json";
const data = JSON.parse(readFileSync(reuseEvidencePath, "utf8"));
assert.deepEqual(data.digests, digests);
assert.deepEqual(data.workload, workload);
assert.deepEqual(data.method.nodeFlags, ["--jitless"]);
for (const runs of Object.values(data.runs)) {
  assert.equal(runs.length, data.method.pairs);
  for (const run of runs) {
    assert.equal(run.value, workload.expected);
    assert.equal(run.durations.length, data.method.samples);
    assert.ok(run.durations.every((t) => Number.isFinite(t) && t > 0));
    assert.ok(Number.isInteger(run.collectionCount) && run.collectionCount >= 0);
    assert.ok(Number.isFinite(run.gcPauseMs) && run.gcPauseMs >= 0);
  }
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
const original = median(data.runs.original.map((run) => run.collectionCount));
const hylo = median(data.runs.hylo.map((run) => run.collectionCount));
const originalPause = median(data.runs.original.map((run) => run.gcPauseMs));
const hyloPause = median(data.runs.hylo.map((run) => run.gcPauseMs));
const originalTime = median(data.runs.original.flatMap((run) => run.durations));
const hyloTime = median(data.runs.hylo.flatMap((run) => run.durations));
export const reusePerformance = {
  original,
  hylo,
  originalPause,
  hyloPause,
  originalTime,
  hyloTime,
  collectionReduction: Math.round((1 - hylo / original) * 100),
  pauseReduction: Math.round((1 - hyloPause / originalPause) * 100),
  environment: data.environment,
  workload,
};
