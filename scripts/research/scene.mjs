import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { transform, scratchElisionPass } from "../../packages/core/src/index.ts";
import { createStradaOracle } from "../../packages/oracle-strada/src/index.ts";

const fileName = "examples/three/sim.ts";
const code = readFileSync(fileName, "utf8");
function compile(passes) {
  const result = transform({ code, fileName }, { createOracle: createStradaOracle, passes });
  if (passes.length)
    assert.ok(
      result.decisions.some((d) => d.optimization === "scratch-elision" && d.status === "applied"),
    );
  return result.code;
}
const baseline = compile([]);
const optimized = compile([scratchElisionPass]);
assert.ok(baseline.includes("const d = { dx:"));
assert.ok(!optimized.includes("const d = { dx:"));
export const snippets = [baseline, optimized].map((source) =>
  source
    .split("\n")
    .filter((l) => /const d = \{|let __hylo_s\d+_d[xyz] = /.test(l))
    .map((l) => l.trim())
    .join("\n"),
);
assert.equal(snippets[1].match(/__hylo_s0_d[xyz] = /g)?.length, 3);
export const simulation = [baseline, optimized]
  .map(
    (source, i) => `const engine${i} = (() => {
  const exports={};
  ${source.replace(/^export (?=class |function |const |let )/gm, "")}
  return {Particles,stepAll,checksum};
})();`,
  )
  .join("\n");

if (import.meta.main) {
  console.log(snippets);
  // The two inputs are fixed, reviewed files in this checkout.
  const engines = new Function(simulation + "\nreturn [engine0,engine1]")();
  const states = engines.map((engine) => new engine.Particles());
  for (let t = 0; t < 140; t++) {
    engines.forEach((engine, i) => engine.stepAll(states[i]));
    for (let i = 0; i < states[0].count; i++) {
      const a = states[0].bodies[i],
        b = states[1].bodies[i];
      if (a.x !== b.x || a.y !== b.y || a.z !== b.z)
        throw new Error("Divergence at step " + (t + 1));
    }
  }
  for (let i = 0; i < 2; i++) assert.equal(engines[i].checksum(states[i]), -1434.254);
  console.log("All positions match across 140 steps.");
}
