// Count what the default pipeline applies to three.js and Match-3D.
// Run before and after a safety change to see what the change costs.
//
//   bun scripts/optimizer-census.ts [--out file.json] [--fixpoint] [--trusting] [files...]
//
// --trusting counts what applies once the caller vouches for the built-in prototypes.
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  defaultOptimizationPasses,
  optimizationPassesAssuming,
  transform,
} from "../packages/core/src/index.ts";
import { createStradaOracle } from "../packages/oracle-strada/src/index.ts";

const root = join(import.meta.dir, "..");
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const out = outIndex >= 0 ? args.splice(outIndex, 2)[1] : undefined;
const fixpointIndex = args.indexOf("--fixpoint");
const fixpoint = fixpointIndex >= 0 && args.splice(fixpointIndex, 1).length > 0;
const trustingIndex = args.indexOf("--trusting");
const trusting = trustingIndex >= 0 && args.splice(trustingIndex, 1).length > 0;
const passes = trusting
  ? optimizationPassesAssuming({ builtinPrototypes: true })
  : defaultOptimizationPasses;

function sources(directory: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(directory).sort()) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) found.push(...sources(path));
    else if (/\.m?[jt]s$/.test(name) && !name.endsWith(".d.ts")) found.push(path);
  }
  return found;
}

const groups: Record<string, string[]> =
  args.length > 0
    ? { files: args }
    : {
        "three.core.js": [join(root, "node_modules/three/build/three.core.js")],
        "three.webgpu.js": [join(root, "node_modules/three/build/three.webgpu.js")],
        "three.core.min.js": [join(root, "node_modules/three/build/three.core.min.js")],
        "three.webgpu.min.js": [join(root, "node_modules/three/build/three.webgpu.min.js")],
        "match-3d": sources(join(root, "examples/match-3d/src")),
        "examples/three": [join(root, "examples/three/sim.ts")],
      };

const report: Record<string, { applied: Record<string, number>; skipped: number; ms: number }> = {};
for (const [group, files] of Object.entries(groups)) {
  const applied: Record<string, number> = {};
  let skipped = 0;
  const start = performance.now();
  for (const fileName of files) {
    const result = transform(
      { code: readFileSync(fileName, "utf8"), fileName },
      {
        createOracle: createStradaOracle,
        passes,
        ...(fixpoint ? { strategy: "fixpoint" as const } : {}),
      },
    );
    for (const decision of result.decisions) {
      if (decision.status === "applied") {
        applied[decision.optimization] = (applied[decision.optimization] ?? 0) + 1;
      } else skipped++;
    }
  }
  report[group] = {
    applied: Object.fromEntries(Object.entries(applied).sort()),
    skipped,
    ms: Math.round(performance.now() - start),
  };
  console.log(relative(root, group) || group, JSON.stringify(report[group]));
}
if (out) writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
