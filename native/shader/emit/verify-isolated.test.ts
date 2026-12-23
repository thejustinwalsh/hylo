// M12 — test: every export on verify-isolated's allow-list still composes through the general
// emitter (materialize → capture → compose → serialize → SPIRV-Cross round-trip) when built fresh.
// Runs the verifier in --dry mode so it reports without touching coverage.json, and asserts all
// pass. Guards against a regression silently dropping one of the isolation-composable nodes.
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const script = join(import.meta.dir, "verify-isolated.ts");
const out = execFileSync("bun", [script, "--dry"], { encoding: "utf8" });
const m = out.match(/verify-isolated: (\d+)\/(\d+) isolation-composable exports verified/);
if (!m) {
  console.error(out);
  throw new Error("verify-isolated produced no result line");
}
const [, passed, total] = m;
if (passed !== total) {
  console.error(out);
  throw new Error(`verify-isolated: only ${passed}/${total} composed — a regression dropped one`);
}
console.log(`verify-isolated PASS: ${passed}/${total} isolation-composable exports compose + round-trip`);
