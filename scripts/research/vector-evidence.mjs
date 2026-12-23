import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  count,
  iterations,
  expected,
  objectConstructions,
  digests,
  variants,
} from "./vector-workload.mjs";

export const evidencePath = "benchmarks/workloads/simd-vec4f/reference.json";
const { batches } = JSON.parse(readFileSync(evidencePath, "utf8"));
assert.ok(batches.length > 0);
const first = batches[0];
const times = { original: [], hylo: [] };
for (const batch of batches) {
  assert.deepEqual(batch.digests, digests, "The published measurements are for different code.");
  assert.deepEqual(batch.environment, first.environment);
  assert.deepEqual(batch.method, first.method);
  assert.deepEqual(batch.workload, { count, iterations, objectConstructions, expected });
  for (const key of Object.keys(times)) {
    assert.equal(batch.runs[key].length, batch.method.pairs);
    for (const run of batch.runs[key]) {
      assert.equal(run.times.length, batch.method.samples);
      assert.ok(run.times.every((value) => Number.isFinite(value) && value > 0));
      assert.equal(run.total, batch.runs.original[0].total);
      times[key].push(...run.times);
    }
  }
}
// Recheck the emitted programs. The recorded timing samples are reviewed observations,
// and the gate stays deterministic.
for (const source of Object.values(variants)) {
  const run = new Function(source.replace(/^export /gm, "") + "\nreturn runSimdVec4f();");
  assert.equal(run(), expected);
}
function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
const original = median(times.original);
const hylo = median(times.hylo);
export const performance = {
  original,
  hylo,
  reduction: Math.round((1 - hylo / original) * 100),
  speedup: original / hylo,
  samples: times.original.length,
  processes: batches.length * first.method.pairs,
  callsPerSample: first.method.callsPerSample,
  warmup: first.method.warmup,
  environment: first.environment,
  expected,
  count,
  iterations,
  objectConstructions,
};

export const gcEvidencePath = "benchmarks/workloads/simd-vec4f/gc-reference.json";
const gc = JSON.parse(readFileSync(gcEvidencePath, "utf8"));
assert.deepEqual(gc.digests, digests, "GC measurements must correspond to the same programs.");
assert.deepEqual(gc.workload, { count, iterations, objectConstructions, expected });
assert.deepEqual(gc.method.nodeFlags, ["--jitless"]);
for (const runs of Object.values(gc.runs)) {
  assert.equal(runs.length, gc.method.pairs);
  for (const run of runs) {
    assert.equal(run.value, expected);
    assert.equal(run.durations.length, gc.method.samples);
    assert.ok(run.durations.every((t) => Number.isFinite(t) && t > 0));
    assert.ok(Number.isInteger(run.collectionCount) && run.collectionCount >= 0);
    assert.ok(Number.isFinite(run.gcPauseMs) && run.gcPauseMs >= 0);
  }
}
const originalCollections = median(gc.runs.original.map((r) => r.collectionCount));
const hyloCollections = median(gc.runs.hylo.map((r) => r.collectionCount));
const originalPause = median(gc.runs.original.map((r) => r.gcPauseMs));
const hyloPause = median(gc.runs.hylo.map((r) => r.gcPauseMs));
const originalTime = median(gc.runs.original.flatMap((r) => r.durations));
const hyloTime = median(gc.runs.hylo.flatMap((r) => r.durations));
export const gcPerformance = {
  originalCollections,
  hyloCollections,
  originalPause,
  hyloPause,
  originalTime,
  hyloTime,
  collectionReduction: Math.round((1 - hyloCollections / originalCollections) * 100),
  pauseReduction: Math.round((1 - hyloPause / originalPause) * 100),
  pairs: gc.method.pairs,
  samples: gc.method.samples,
  warmup: gc.method.warmup,
  environment: gc.environment,
};
