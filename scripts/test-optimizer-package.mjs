import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const tarball = resolve(
  root,
  process.argv[2] ?? `.reports/optimizer-package/hylo-optimizer-${version}.tgz`,
);
const directory = mkdtempSync(join(tmpdir(), "hylo-package-smoke-"));
const run = (command, args) =>
  execFileSync(command, args, { cwd: directory, stdio: "inherit", timeout: 180000 });
try {
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({
      private: true,
      type: "module",
    }),
  );
  run("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--package-lock=false",
    tarball,
    "vite@7.3.8",
  ]);
  cpSync(join(root, "benchmarks/workloads/simd-vec4f/sim.ts"), join(directory, "sim.ts"));
  writeFileSync(
    join(directory, "verify-vite.mjs"),
    `
import assert from "node:assert/strict";
import { build } from "vite";
import { hylo } from "hylo-optimizer/vite";
import { transform, simplifyPass } from "hylo-optimizer";
import { createStradaOracle } from "hylo-optimizer/oracle";
const result = transform({fileName:"example.ts",code:"export const answer: number = 6 * 7;"},{createOracle:createStradaOracle,passes:[simplifyPass]});
assert.match(result.code, /answer = 42/);
async function bundle(plugin) {
  const result = await build({
    configFile: false,
    envFile: false,
    plugins: plugin ? [plugin] : [],
    logLevel: "silent",
    build: {write:false, minify:false, lib:{entry:"sim.ts",formats:["es"],fileName:"sim"}},
  });
  const output = Array.isArray(result) ? result[0] : result;
  return output.output[0].code;
}
const baseline = await bundle();
const decisions = [];
const optimized = await bundle(hylo({onDecisions:(_, rows)=>decisions.push(...rows)}));
const execute = async (code) => (await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"))).runSimdVec4f();
assert.equal(await execute(baseline), 459736.60932793096);
assert.equal(await execute(optimized), await execute(baseline));
assert.equal(decisions.filter(row=>row.optimization==="scratch-elision" && row.status==="applied").length,4);
assert.notEqual(baseline, optimized);
assert.match(optimized, /__hylo_s[0-9]+_x/);
console.log("Installed Vite plugin replaced four vector allocations in the emitted bundle; Node result matches baseline.");
`,
  );
  writeFileSync(
    join(directory, "verify-bun.mjs"),
    `
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hyloBun } from "hylo-optimizer/bun";
const decisions=[];
async function bundle(plugins) {
 const result=await Bun.build({entrypoints:["sim.ts"],target:"node",format:"esm",plugins});
 assert.ok(result.success);
 return result.outputs[0].text();
}
const baseline=await bundle([]);
const optimized=await bundle([hyloBun({onDecisions:(_,rows)=>decisions.push(...rows)})]);
const execute=(code)=>execFileSync("node",["--input-type=module","-"],{input:code+"\\nconsole.log(runSimdVec4f());",encoding:"utf8"}).trim();
assert.equal(execute(baseline),"459736.60932793096");
assert.equal(execute(optimized),execute(baseline));
assert.equal(decisions.filter(row=>row.optimization==="scratch-elision" && row.status==="applied").length,4);
assert.match(optimized,/__hylo_s[0-9]+_x/);
assert.notEqual(baseline,optimized);
console.log("Installed Bun plugin replaced four vector allocations in the emitted bundle; Node result matches baseline.");
`,
  );
  writeFileSync(
    join(directory, "verify-types.ts"),
    `
import { defineConfig } from "vite";
import { hylo } from "hylo-optimizer/vite";
import { defaultOptimizationPasses, transform } from "hylo-optimizer";
import { createStradaOracle } from "hylo-optimizer/oracle";
const result = transform({fileName:"example.ts",code:"const n=6*7;"},{createOracle:createStradaOracle,passes:defaultOptimizationPasses});
export default defineConfig({plugins:[hylo({onDecisions:(_,rows)=>console.log(rows.length, result.code)})]});
`,
  );
  run(process.execPath, [
    "node_modules/typescript/bin/tsc",
    "--noEmit",
    "--module",
    "NodeNext",
    "--target",
    "ES2022",
    "--skipLibCheck",
    "--strict",
    "verify-types.ts",
  ]);
  run(process.execPath, ["verify-vite.mjs"]);
  run("bun", ["verify-bun.mjs"]);
  console.log("Verified the installed package in a fresh project.");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
