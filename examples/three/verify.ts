import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { build } from "vite";
import {
  shapeStabilizationPass,
  commandBufferSroaPass,
  scratchElisionPass,
  loopBoundCachePass,
  loopUnrollPass,
  inlinePass,
  hoistReusePass,
  simplifyPass,
  type DecisionRecord,
} from "../../packages/core/src/index.ts";
import { hylo } from "../../packages/plugin-vite/src/index.ts";
import { hyloBun } from "../../packages/plugin-bun/src/index.ts";

const entry = join(import.meta.dir, "scene.mjs");
const passes = [
  shapeStabilizationPass,
  commandBufferSroaPass,
  scratchElisionPass,
  loopBoundCachePass,
  loopUnrollPass,
  inlinePass,
  hoistReusePass,
  simplifyPass,
];

const node = process.env.HYLO_NODE ?? "node";
const hermes = process.env.HYLO_HERMES;
function run(binary: string, path: string) {
  const text = execFileSync(binary, [path], { encoding: "utf8", timeout: 30000 });
  return JSON.parse(text) as unknown;
}

const reference = run(node, entry);
assert.deepEqual(reference, {
  count: 20_000,
  steps: 140,
  checksum: -1434.254,
  center: [0.030288, 0.011329, -0.018351],
  cases: JSON.parse(readFileSync(join(import.meta.dir, "math.golden.json"), "utf8")),
});
console.log(
  "Node source matched 5 math cases and 20,000 particles over 140 steps (checksum -1434.254).",
);

type BuildOptions = {
  passes: typeof passes;
  onDecisions: (id: string, rows: readonly DecisionRecord[]) => void;
};

async function viteBuild(options?: BuildOptions) {
  const result = await build({
    root: import.meta.dir,
    configFile: false,
    publicDir: false,
    envFile: false,
    logLevel: "silent",
    plugins: options ? [hylo(options)] : [],
    build: {
      target: "es2019",
      write: false,
      minify: false,
      rollupOptions: { input: entry, output: { format: "iife" } },
    },
  });
  if (!("output" in result) || result.output.length !== 1) {
    throw new Error("Expected one Vite bundle");
  }
  return result.output[0].code;
}

async function bunBuild(options?: BuildOptions) {
  const result = await Bun.build({
    entrypoints: [entry],
    plugins: options ? [hyloBun(options)] : [],
    format: "iife",
    target: "browser",
  });
  if (!result.success) throw new AggregateError(result.logs, "Bun bundle failed");
  if (result.outputs.length !== 1) throw new Error("Expected one Bun bundle");
  return result.outputs[0]!.text();
}

const directory = mkdtempSync(join(tmpdir(), "hylo-three-"));

function checkOutput(label: string, code: string) {
  const script = join(directory, "bundle.js");
  writeFileSync(script, code);
  assert.deepEqual(run(node, script), reference);
  console.log(label, "matched Node.");
  if (hermes) {
    // The standalone Hermes CLI exposes print in place of console.log.
    const printer = 'if (typeof console === "undefined") { var console = { log: print }; }\n';
    writeFileSync(script, printer + code);
    assert.deepEqual(run(hermes, script), reference);
    console.log(label, "matched Hermes.");
  }
}

async function verifyBundler(name: string, bundle: typeof viteBuild) {
  checkOutput(name, await bundle());
  const decisions: DecisionRecord[] = [];
  const code = await bundle({
    passes,
    onDecisions(id, rows) {
      if (basename(id) === "sim.ts") decisions.push(...rows);
    },
  });
  const delta = decisions.find(
    (row) => row.optimization === "scratch-elision" && row.status === "applied",
  );
  assert(delta, name + " skipped the particle delta optimization");
  assert.deepEqual((delta.evidence as { keys?: unknown })?.keys, ["dx", "dy", "dz"]);
  for (const required of ["scalar-replaceable", "reflective-observation"]) {
    assert(
      delta.proof?.stages.some((s) => s.stage === required && s.result === "pass"),
      name + " missing proof for " + required,
    );
  }
  console.log(name, "recorded scratch-elision for dx, dy, dz.");
  checkOutput(name + " + Hylo", code);
}

try {
  await verifyBundler("Vite", viteBuild);
  await verifyBundler("Bun", bunBuild);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
if (!hermes) console.log("Hermes skipped. Set HYLO_HERMES to the executable to include it.");
