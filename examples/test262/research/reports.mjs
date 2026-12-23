import assert from "node:assert/strict";
import {
  summarizeTest262Reports,
  summarizeTest262Inventory,
} from "../../../packages/test262/src/index.ts";

// Synthetic examples exercise the released analysis tool. They contain no test execution results.
function sharedDiagnostic() {
  const reason = "ToNumber object conversion missing";
  const files = [
    "test/language/expressions/addition/coercion.js",
    "test/language/expressions/subtraction/coercion.js",
    "test/language/expressions/less-than/coercion.js",
    "test/language/expressions/multiplication/coercion.js",
  ];
  const report = {
    test262Revision: "a".repeat(40),
    rows: files.map((file) => ({ file, verdict: "native-blocked", reason })),
  };
  return summarizeTest262Reports([report]).clusters.map(({ id, reasonGroups }) => ({
    id,
    reasonGroups,
  }));
}

function prioritizeCorrectness() {
  const blocked = Array.from({ length: 12 }, (_, i) => ({
    file: `test/language/expressions/addition/conversion-${i}.js`,
    verdict: "native-blocked",
    reason: "ToNumber object conversion missing",
  }));
  const report = {
    test262Revision: "a".repeat(40),
    rows: [
      ...blocked,
      {
        file: "test/language/runtime/crash.js",
        verdict: "native-crash",
        reason: "process terminated",
      },
      {
        file: "test/language/runtime/value.js",
        verdict: "native-blocked",
        reason: "HyloValue reached numeric op without dominating unbox guard",
      },
    ],
  };
  return summarizeTest262Reports([report]).clusters.map(({ id, priority, rowCount }) => ({
    id,
    priority,
    rowCount,
  }));
}

function mergeSlices() {
  const test262Revision = "a".repeat(40);
  const first = {
    test262Revision,
    counts: { pass: 100 }, // An intentionally stale aggregate.
    rows: [
      { file: "test/language/a.js", verdict: "pass", reason: "ok" },
      { file: "test/language/b.js", verdict: "native-incorrect", reason: "result mismatch" },
      { file: "test/language/c.js", verdict: "adapter-failed", reason: "adapter error" },
    ],
  };
  const second = {
    test262Revision,
    rows: [
      { file: "test/language/d.js", verdict: "native-blocked", reason: "ToNumber missing" },
      { file: "test/language/e.js", verdict: "native-crash", reason: "process terminated" },
      { file: "test/language/f.js", verdict: "skipped-by-policy", reason: "non-strict-only" },
      { file: "test/language/g.js", verdict: "skipped-unimplemented", reason: "async missing" },
    ],
  };
  const result = summarizeTest262Reports([first, second]);
  return {
    counts: result.counts,
    classifiedNonPassRows: result.clusters.reduce((total, group) => total + group.rowCount, 0),
  };
}

function rejectInvalidMerges() {
  const a = {
    test262Revision: "a".repeat(40),
    rows: [{ file: "test/language/a.js", verdict: "pass", reason: "ok" }],
  };
  const b = { test262Revision: "b".repeat(40), rows: [] };
  const inputs = { mixedRevisions: [a, b], duplicateRows: [a, a] };
  return Object.fromEntries(
    Object.entries(inputs).map(([kind, reports]) => {
      try {
        summarizeTest262Reports(reports);
        return [kind, "accepted"];
      } catch (error) {
        return [kind, error.message];
      }
    }),
  );
}

function filterInventory() {
  const paths = [
    "test/built-ins/Array/map.js",
    "test/built-ins/Array/map.js",
    "test/built-ins/Array/data_FIXTURE.js",
    "test/built-ins/Number/isFinite.js",
    "README.md",
  ];
  return summarizeTest262Inventory(paths).map(({ id, rowCount }) => ({ id, rowCount }));
}

const examples = {
  sharedDiagnostic,
  prioritizeCorrectness,
  mergeSlices,
  rejectInvalidMerges,
  filterInventory,
};
const results = Object.fromEntries(
  Object.entries(examples).map(([id, run]) => [
    id,
    {
      input: run.toString(),
      output: run(),
    },
  ]),
);
assert.equal(results.sharedDiagnostic.output[0].reasonGroups[0].count, 4);
assert.deepEqual(
  results.prioritizeCorrectness.output.map(({ priority, rowCount }) => [priority, rowCount]),
  [
    ["P0", 1],
    ["P0", 1],
    ["P1", 12],
  ],
);
assert.equal(results.mergeSlices.output.counts.pass, 1);
assert.equal(results.mergeSlices.output.classifiedNonPassRows, 6);
assert.equal(results.rejectInvalidMerges.output.mixedRevisions, "Mixed Test262 revisions");
assert.match(results.rejectInvalidMerges.output.duplicateRows, /^Duplicate test row/);
assert.equal(
  results.filterInventory.output.reduce((total, group) => total + group.rowCount, 0),
  2,
);
console.log(JSON.stringify(results, null, 2));
