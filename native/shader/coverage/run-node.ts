// M3 coverage harness — per-node verify entry point + matrix summary.
//
//   bun run-node.ts                # print coverage summary (counts, categories, blocked)
//   bun run-node.ts <node>         # run a verified node's differential test, or report
//                                  # its status (unmapped/blocked nodes block the shader)
//
// Probe the recorded fixture without rewriting coverage.json.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

interface Entry {
  name: string;
  kind: string;
  category: string;
  status: "unmapped" | "verified" | "blocked";
  reason?: string;
  test?: string;
}
interface Matrix {
  total: number;
  verified: number;
  blocked: number;
  unmapped: number;
  byCategory: Record<string, number>;
  entries: Entry[];
}

const here = import.meta.dir;
const repoRoot = `${here}/../../..`;
const matrix = JSON.parse(readFileSync(`${here}/coverage.json`, "utf8")) as Matrix;

// The lowerable value-node surface — the real coverage target. The other exports
// (lighting-material compositions, and "other": enums, callbacks, classes, builder
// helpers) are not single lowerable value-nodes, so 631 is the wrong denominator.
const CORE_CATEGORIES = new Set([
  "constructor", "math", "operator", "accessor", "channel", "control-flow", "structural", "constant",
]);

function summary(): void {
  const pct = ((matrix.verified / matrix.total) * 100).toFixed(1);
  console.log(`TSL coverage: ${matrix.verified}/${matrix.total} verified (${pct}%), ${matrix.blocked} blocked, ${matrix.unmapped} unmapped`);
  const core = matrix.entries.filter((e) => CORE_CATEGORIES.has(e.category));
  // Blocked core nodes (e.g. compute-only subgroup ops) are not AOT-lowerable in a fragment
  // path, so they belong outside the denominator — the same logic that excluded lighting/infra.
  const lowerable = core.filter((e) => e.status !== "blocked");
  const lvVerified = lowerable.filter((e) => e.status === "verified").length;
  const lvPct = ((lvVerified / lowerable.length) * 100).toFixed(1);
  const coreBlocked = core.length - lowerable.length;
  console.log(
    `lowerable core: ${lvVerified}/${lowerable.length} verified (${lvPct}%) — ` +
      `excludes ${matrix.total - core.length} non-value exports (lighting/other/infra) + ${coreBlocked} blocked`,
  );
  console.log("byCategory:", JSON.stringify(matrix.byCategory));
  const blocked = matrix.entries.filter((e) => e.status === "blocked");
  if (blocked.length) {
    const byReason = new Map<string, number>();
    for (const e of blocked) byReason.set(e.reason ?? "(no predicate)", (byReason.get(e.reason ?? "(no predicate)") ?? 0) + 1);
    console.log(`blocked (${blocked.length}):`);
    for (const [reason, n] of byReason) console.log(`  ${n}× ${reason}`);
  }
}

const arg = process.argv[2];
if (!arg || arg === "--summary") {
  summary();
  process.exit(0);
}

const entry = matrix.entries.find((e) => e.name === arg);
if (!entry) {
  console.error(`unknown TSL node: ${arg}`);
  process.exit(64);
}
if (entry.status !== "verified") {
  const why = entry.reason ? ` (${entry.reason})` : "";
  console.log(`${arg}: ${entry.status}${why} — shaders using it stay on the runtime path`);
  process.exit(entry.status === "blocked" ? 0 : 1);
}
if (!entry.test) {
  console.error(`${arg}: marked verified but has no differential test path`);
  process.exit(1);
}
try {
  execFileSync("bun", [`${repoRoot}/${entry.test}`, "--dry"], { encoding: "utf8", stdio: "inherit" });
  console.log(`${arg}: fixture completed (${entry.test})`);
  process.exit(0);
} catch {
  console.error(`${arg}: differential test FAILED (${entry.test})`);
  process.exit(1);
}
