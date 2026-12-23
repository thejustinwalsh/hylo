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
