import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { transform, scratchElisionPass } from "../../packages/core/src/index.ts";
import { createStradaOracle } from "../../packages/oracle-strada/src/index.ts";

export const fileName = "benchmarks/workloads/simd-vec4f/sim.ts";
export const input = readFileSync(fileName, "utf8");
export const expected = 459736.60932793096;
export const count = 4096;
export const iterations = 64;
export const objectConstructions = count * iterations * 4;
export const sha256 = (source) => createHash("sha256").update(source).digest("hex");

const baseline = transform(
  { code: input, fileName },
  { createOracle: createStradaOracle, passes: [] },
);
const optimized = transform(
  { code: input, fileName },
  { createOracle: createStradaOracle, passes: [scratchElisionPass] },
);
assert.equal(
  optimized.decisions.filter(
    (row) => row.optimization === "scratch-elision" && row.status === "applied",
  ).length,
  4,
);
assert.equal((baseline.code.match(/const [abcd] = \{/g) ?? []).length, 4);
assert.equal((optimized.code.match(/const [abcd] = \{/g) ?? []).length, 0);
export const variants = { original: baseline.code, hylo: optimized.code };
export const digests = {
  input: sha256(input),
  original: sha256(baseline.code),
  hylo: sha256(optimized.code),
};

const before = input.match(/const c: vec4f = \{[\s\S]+?\n\s*\};/)[0];
const after = optimized.code.match(/let __hylo_s2_x = [^\n]+;/)[0];
export const excerpts = {
  input: before
    .split("\n")
    .map((line, i) => (i === 0 ? line.trim() : line.trimStart()))
    .map((line, i, lines) => (i > 0 && i < lines.length - 1 ? "  " + line : line))
    .join("\n"),
  output: after.replaceAll(", __hylo_s2_", ",\n    __hylo_s2_"),
};
