// M3 expansion lowerings: TSL builtins with no single MLIR spirv-dialect op, lowered to
// an exact identity over primitives. Two-legged verification, both legs required:
//   (1) the identity is the builtin — the shared formula, evaluated in TS, matches the
//       GLSL reference across each builtin's sample grid (incl. negatives / out-of-range /
//       total-internal-reflection), to f32 tol — scalar and vec3 results alike;
//   (2) the identity lowers to well-formed SPIR-V — emit → shim → valid magic → spirv-cross
//       round-trips to GLSL with a fragment output.
// The MLIR lowering and the TS evaluator consume the *same* typed tree, so (1) proving the
// formula correct and (2) proving it lowers cleanly together establish that the emitted
// shader computes the builtin. Run: bun coverage/expansions.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPANSIONS, type Val, emitExpansionFragment, evalExpansion, glslReference } from "./expansions.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const TOL = 1e-5;
function close(a: Val, b: Val): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= TOL;
  if (Array.isArray(a) && Array.isArray(b)) return a.every((ai, i) => Math.abs(ai - b[i]!) <= TOL);
  return false;
}

let mathChecks = 0;
for (const [tsl, exp] of Object.entries(EXPANSIONS)) {
  for (const env of exp.samples) {
    const got = evalExpansion(tsl, env);
    const want = glslReference(tsl, env);
    assert.ok(close(got, want), `${tsl}(${JSON.stringify(env)}): expansion ${JSON.stringify(got)} != GLSL ${JSON.stringify(want)}`);
    mathChecks++;
  }
}

const tmp = mkdtempSync(join(tmpdir(), "hylo-expand-"));
let spvChecks = 0;
try {
  for (const tsl of Object.keys(EXPANSIONS)) {
    const text = emitExpansionFragment(tsl);
    const spv = serializeSpirvText(text);
    assert.ok(
      spv.length >= 4 && new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) === 0x07230203,
      `${tsl}: expansion did not serialize to valid SPIR-V`,
    );
    const spvPath = join(tmp, `${tsl}.spv`);
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${tsl}: round-trip GLSL has an entry point`);
    assert.match(glsl, /fragColor|_out|o_/, `${tsl}: round-trip GLSL has a fragment output`);
    spvChecks++;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const scalar = Object.entries(EXPANSIONS).filter(([, e]) => e.result === "s").map(([n]) => n);
const vector = Object.entries(EXPANSIONS).filter(([, e]) => e.result === "v").map(([n]) => n);
console.log(`M3 expansions PASS: ${Object.keys(EXPANSIONS).length} builtins — ${mathChecks} identity checks, ${spvChecks} SPIR-V round-trips`);
console.log(`  scalar: ${scalar.join(", ")}`);
console.log(`  vector: ${vector.join(", ")}`);
