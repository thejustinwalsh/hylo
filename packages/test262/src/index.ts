import {
  TEST262_VERDICTS,
  clusterTest262InventoryFiles,
  clusterTest262SubstrateFrontiers,
  countVerdicts,
  type Test262SubstrateFrontierRow,
  type Test262FrontierVerdict,
} from "./classifier.ts";

export * from "./classifier.ts";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVerdict(value: unknown): value is Test262FrontierVerdict {
  return TEST262_VERDICTS.some((verdict) => value === verdict);
}

function testFile(file: unknown): file is string {
  return (
    typeof file === "string" &&
    file.startsWith("test/") &&
    file.endsWith(".js") &&
    !file.includes("\\") &&
    !file.split("/").some((part) => !part || part === "." || part === "..")
  );
}

/** Group paths from an external file list. Never load or evaluate test code. */
export function summarizeTest262Inventory(lines: readonly string[]) {
  const files = new Set(lines.filter((file) => testFile(file) && !file.endsWith("_FIXTURE.js")));
  if (files.size === 0) throw new Error("Expected Test262 paths such as test/language/example.js");
  return clusterTest262InventoryFiles([...files]);
}

/** Combine disjoint report slices at one upstream revision. Counts come from individual rows. */
export function summarizeTest262Reports(reports: readonly unknown[]) {
  let test262Revision: string | undefined;
  const rows: Test262SubstrateFrontierRow[] = [];
  const seen = new Set<string>();
  for (const report of reports) {
    if (!record(report) || !Array.isArray(report.rows))
      throw new Error("Expected a report with a rows array");
    const revision = report.test262Revision;
    if (typeof revision !== "string" || !/^(?:[\da-f]{40}|[\da-f]{64})$/i.test(revision)) {
      throw new Error("Expected a full test262Revision commit ID");
    }
    if (test262Revision !== undefined && test262Revision !== revision.toLowerCase()) {
      throw new Error("Mixed Test262 revisions");
    }
    test262Revision = revision.toLowerCase();
    for (const row of report.rows) {
      if (
        !record(row) ||
        !testFile(row.file) ||
        row.file.endsWith("_FIXTURE.js") ||
        !isVerdict(row.verdict) ||
        typeof row.reason !== "string"
      ) {
        throw new Error(
          "Expected each test row to contain a test file, a known verdict and a reason",
        );
      }
      if (seen.has(row.file)) throw new Error(`Duplicate test row ${row.file}`);
      seen.add(row.file);
      rows.push({ file: row.file, verdict: row.verdict, reason: row.reason });
    }
  }
  if (test262Revision === undefined) throw new Error("Expected at least one Test262 report");
  const { clusters } = clusterTest262SubstrateFrontiers(rows);
  return {
    test262Revision,
    counts: countVerdicts(rows),
    clusters: clusters.map(({ id, label, priority, rowCount, verdictCounts, reasonGroups }) => ({
      id,
      label,
      priority,
      rowCount,
      verdictCounts,
      reasonGroups,
    })),
  };
}
