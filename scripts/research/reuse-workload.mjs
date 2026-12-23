import assert from "node:assert/strict";
import { transform, hoistReusePass } from "../../packages/core/src/index.ts";
import { createStradaOracle } from "../../packages/oracle-strada/src/index.ts";
import { readFileSync } from "node:fs";
import { sha256 } from "./vector-workload.mjs";

export const input = readFileSync("benchmarks/workloads/hoist-reuse/sim.ts", "utf8").trimEnd();
export const count = 131072;
export const expected = (count * (2 * count * count + 1)) / 3;
const original = transform(
  { code: input, fileName: "example.ts" },
  { createOracle: createStradaOracle, passes: [] },
);
const hylo = transform(
  { code: input, fileName: "example.ts" },
  { createOracle: createStradaOracle, passes: [hoistReusePass] },
);
assert.ok(
  hylo.decisions.some((row) => row.status === "applied" && row.optimization === "hoist-reuse"),
);
export const variants = { original: original.code, hylo: hylo.code };
export const digests = {
  input: sha256(input),
  original: sha256(original.code),
  hylo: sha256(hylo.code),
};
export const workload = { count, expected, originalConstructions: count, hyloConstructions: 1 };
