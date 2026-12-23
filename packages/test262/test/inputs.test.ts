import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  TEST262_VERDICTS,
  summarizeTest262Inventory,
  summarizeTest262Reports,
} from "../src/index.ts";

const revision = "a".repeat(40);
const row = {
  file: "test/language/async/example.js",
  verdict: "skipped-unimplemented",
  reason: "async test",
};
const report = { test262Revision: revision, rows: [row] };

describe("report input", () => {
  it("counts unsupported rows separately from policy and ignores stale aggregate counts", () => {
    const result = summarizeTest262Reports([
      { ...report, counts: { pass: 42 } },
      {
        test262Revision: revision,
        rows: [
          {
            file: "test/language/sloppy.js",
            verdict: "skipped-by-policy",
            reason: "non-strict-only test",
          },
          { file: "test/language/basic.js", verdict: "pass", reason: "ok" },
        ],
      },
    ]);
    expect(result.counts).toMatchObject({
      "skipped-unimplemented": 1,
      "skipped-by-policy": 1,
      pass: 1,
    });
    expect(result.clusters).toHaveLength(2);
    expect(
      result.clusters.find((cluster) => cluster.id === "async-generator-substrate"),
    ).toMatchObject({
      verdictCounts: { "skipped-unimplemented": 1, "skipped-by-policy": 0 },
    });
  });

  it("rejects missing and mixed revisions, overlapping inputs and malformed rows", () => {
    expect(() => summarizeTest262Reports([])).toThrow(/at least one/);
    expect(() => summarizeTest262Reports([{ rows: [] }])).toThrow(/commit ID/);
    expect(() => summarizeTest262Reports([{ ...report, test262Revision: "a".repeat(39) }])).toThrow(
      /commit ID/,
    );
    expect(() =>
      summarizeTest262Reports([report, { ...report, test262Revision: "b".repeat(40) }]),
    ).toThrow(/Mixed/);
    expect(() => summarizeTest262Reports([report, report])).toThrow(/Duplicate/);
    for (const invalid of [
      null,
      { ...row, verdict: "ignored" },
      { ...row, file: "test/../other.js" },
      { ...row, file: "test/input_FIXTURE.js" },
      { ...row, reason: 1 },
    ]) {
      expect(() => summarizeTest262Reports([{ ...report, rows: [invalid] }])).toThrow(/test row/);
    }
  });

  it("preserves every verdict count when disjoint slices arrive in any order", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...TEST262_VERDICTS), { maxLength: 32 }), (verdicts) => {
        const rows = verdicts.map((verdict, i) => ({
          file: `test/language/${i}.js`,
          verdict,
          reason: i % 2 === 0 ? "Symbol" : "iterator",
        }));
        const combined = summarizeTest262Reports([{ ...report, rows }]);
        expect(
          summarizeTest262Reports([
            { ...report, rows: rows.filter((_, i) => i % 2 === 1) },
            { ...report, rows: rows.filter((_, i) => i % 2 === 0) },
          ]),
        ).toEqual(combined);
        for (const verdict of TEST262_VERDICTS) {
          const n = verdicts.filter((v) => v === verdict).length;
          expect(combined.counts[verdict]).toBe(n);
          const inClusters = combined.clusters.reduce(
            (sum, c) => sum + c.verdictCounts[verdict],
            0,
          );
          expect(inClusters).toBe(verdict === "pass" ? 0 : n);
        }
      }),
      { seed: 262, numRuns: 100 },
    );
  });
});

describe("inventory input", () => {
  it("filters fixtures, ignores duplicate names and selects examples independently of input order", () => {
    const files = Array.from({ length: 12 }, (_, i) => `test/built-ins/Set/method${i}.js`);
    const result = summarizeTest262Inventory([
      ...files,
      ...files,
      "test/ignore_FIXTURE.js",
      "README.md",
    ]);
    expect(result).toEqual(summarizeTest262Inventory(files.toReversed()));
    expect(result).toEqual([
      {
        id: "collections-inventory",
        label: expect.any(String),
        rowCount: 12,
        examples: files.toSorted().slice(0, 8),
      },
    ]);
    expect(() => summarizeTest262Inventory(["test/ignore_FIXTURE.js"])).toThrow(
      /Expected Test262 paths/,
    );
  });
});
