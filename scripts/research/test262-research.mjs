import { readFileSync } from "node:fs";

const root = "examples/test262/research";
const inventoryPath = `${root}/inventory.json`;
const reportsPath = `${root}/reports.json`;
export const test262Inventory = JSON.parse(readFileSync(inventoryPath, "utf8"));
const reports = JSON.parse(readFileSync(reportsPath, "utf8"));
const count = (value) => value.toLocaleString("en-US");

function reportEntry(id, example, title, description, impact, detail) {
  const { input, output } = reports[example];
  return {
    id,
    title,
    description,
    impact,
    detail,
    input,
    output: JSON.stringify(output, null, 2),
    inLabel: "Synthetic JavaScript example",
    outLabel: "Actual analysis output",
    source: `${root}/reports.mjs`,
    reference: reportsPath,
  };
}

export const test262Research = [
  {
    id: "inventory-families",
    title: "Group an entire Test262 inventory",
    description:
      "Start a compiler implementation or investigate an unsupported JavaScript feature by surveying the standard's test inventory. Hylo classifies committed JavaScript paths into feature families so you can select a focused test slice.",
    impact: `${count(test262Inventory.candidatePaths)} candidate paths in ${test262Inventory.familyCount} feature families`,
    detail: `Against public Test262 revision ${test262Inventory.test262Revision.slice(0, 7)}, the analyzer counted ${count(test262Inventory.trackedJavaScriptPaths)} tracked JavaScript paths under test/, excluded ${count(test262Inventory.fixturePaths)} fixture paths and assigned every remaining path to one naming-rule group. Counts cover all candidate paths at that revision, including drafts and policy exclusions. No tests were executed.`,
    input: "node examples/test262/research/inventory.mjs /path/to/test262",
    output: JSON.stringify(
      { ...test262Inventory, families: test262Inventory.families.slice(0, 3) },
      null,
      2,
    ),
    inLabel: "Inventory demo command",
    outLabel: "Actual JSON excerpt (3 of 22 families)",
    source: `${root}/inventory.mjs`,
    reference: inventoryPath,
  },
  reportEntry(
    "shared-diagnostics",
    "sharedDiagnostic",
    "Group related compiler failures",
    "Different JavaScript operations can depend on the same runtime semantic operation. Hylo groups recorded failures by diagnostic and source path and collects repeated reasons with their exact test paths.",
    "4 recorded failures grouped under one conversion diagnostic",
    "In this synthetic report, addition, subtraction, comparison and multiplication are all blocked by the same ToNumber diagnostic. The group points to a shared implementation area for investigation while retaining every test path. Classifications are heuristic and need confirmation from the original failures.",
  ),
  reportEntry(
    "correctness-priority",
    "prioritizeCorrectness",
    "Surface correctness problems first",
    "The analyzer ranks actual wrong results, crashes, adapter failures and representation-boundary diagnostics ahead of high-count unsupported feature groups.",
    "2 critical rows ahead of a 12-row conversion group",
    "The synthetic report contains one native crash, one missing dynamic-value guard and twelve blocked conversions. Both critical groups receive P0 priority and appear first, independently of group size.",
  ),
  reportEntry(
    "merge-reports",
    "mergeSlices",
    "Combine disjoint test run reports",
    "Separate runs can cover different test families. Hylo merges slices of the same upstream revision and recomputes outcome totals from individual rows, preserving each verdict.",
    "7 distinct verdicts preserved across 2 report slices",
    "One synthetic slice claims 100 passes in a stale aggregate. The merged result counts one actual pass from the supplied rows, reports policy and unsupported rows independently and includes the remaining six rows in diagnostic clusters.",
  ),
  reportEntry(
    "guard-report-integrity",
    "rejectInvalidMerges",
    "Reject incompatible report inputs",
    "Combining reports from different upstream commits or overlapping test slices can double-count observations. Hylo requires a full upstream revision and one observation per file path.",
    "2 incompatible merges rejected",
    "These synthetic inputs exercise both rejection paths. Compare reports at the same upstream revision and resolve overlaps before combining them.",
  ),
  reportEntry(
    "filter-inventory",
    "filterInventory",
    "Filter duplicated and helper paths",
    "When a file list contains repeated paths, support files or non-test entries, the inventory excludes them before counting feature groups.",
    "5 synthetic file-list entries resolve to 2 candidate paths",
    "The repeated Array path counts once, the fixture suffix and README are excluded, and the Number path counts in its own group. Inventory analysis uses path patterns and cannot identify every support file or the features a test actually exercises.",
  ),
];

export function test262Hero() {
  const top = test262Inventory.families.slice(0, 4);
  const max = top[0].rowCount;
  return `<figure class="vector-comparison">
    <figcaption class="chart-heading">Test262 candidate inventory</figcaption>
    <div class="allocation-result"><strong>${count(test262Inventory.candidatePaths)}</strong><span>candidate JavaScript paths in ${test262Inventory.familyCount} feature families</span></div>
    ${top.map(({ label, rowCount }) => `<div class="bar-label"><span>${label.replace(/ inventory$/, "")}</span><strong>${count(rowCount)}</strong></div><div class="comparison-track"><div class="comparison-bar after" style="width:${(100 * rowCount) / max}%"></div></div>`).join("")}
    <p class="chart-note">The four largest naming-rule groups at upstream revision <a href="https://github.com/tc39/test262/tree/${test262Inventory.test262Revision}">${test262Inventory.test262Revision.slice(0, 7)}</a>. ${count(test262Inventory.fixturePaths)} fixture paths excluded. This is a file inventory.</p>
    <a class="chart-link" href="https://github.com/thejustinwalsh/hylo/blob/HEAD/${inventoryPath}">Full inventory counts and reproduction code ↗</a>
  </figure>`;
}
