import { createStradaOracle } from "@hylo/oracle-strada";
import { describe, expect, it } from "vitest";
import { optimizationPassesAssuming } from "../src/default-passes.ts";
import type { Pass } from "../src/pass.ts";
import type { TransformOptions } from "../src/transform.ts";
import { transform } from "../src/transform.ts";
import { execute } from "./differential.ts";
import { generateProgram } from "./program-generator.ts";

const OPTIMIZATIONS = [
  "shape-stabilization",
  "command-buffer-sroa",
  "scratch-elision",
  "tuple-sroa",
  "loop-bound-cache",
  "loop-unroll",
  "inline",
  "hoist-reuse",
  "constant-fold",
  "dead-code-elimination",
] as const;

// These programs leave the built-in prototypes alone, so every pass may rely on
// them. That lets shape-stabilization and command-buffer-sroa apply. The
// default passes, which assume nothing, are checked by optimizer-fuzz.test.ts.
const passesUnderTest = optimizationPassesAssuming({ builtinPrototypes: true });

type Configuration = { passes: readonly Pass[]; strategy?: TransformOptions["strategy"] };

/**
 * Run the program for each seed as written and as optimized, and require the
 * same log, escaped objects, counters and errors. `applied` counts how often
 * each optimization was applied, so a later test can check the run used it.
 */
function compareRuns(
  first: number,
  count: number,
  configurations: readonly Configuration[],
  applied: Map<string, number>,
): void {
  for (let seed = first; seed < first + count; seed++) {
    const code = generateProgram(seed);
    // Odd seeds are checked as JavaScript, where the checker infers less.
    const fileName = seed % 2 === 1 ? "probe.js" : "probe.ts";
    const expected = execute(code);
    for (const { passes, strategy } of configurations) {
      const result = transform(
        { code, fileName },
        { createOracle: createStradaOracle, passes, ...(strategy ? { strategy } : {}) },
      );
      const label = `seed ${seed}, ${strategy ?? "single"}, ${passes.map((p) => p.name).join("+")}`;
      expect(execute(result.code), label).toStrictEqual(expected);
      for (const decision of result.decisions) {
        if (decision.status !== "applied") continue;
        applied.set(decision.optimization, (applied.get(decision.optimization) ?? 0) + 1);
      }
    }
  }
}

// Each test covers a short run of seeds, so the worker can report between them.
const CHUNK = 10;
const suites: readonly [name: string, chunks: number, configurations: readonly Configuration[]][] =
  [
    ["with each pass on its own", 6, passesUnderTest.map((pass) => ({ passes: [pass] }))],
    ["with the default pipeline", 14, [{ passes: passesUnderTest }]],
    [
      "with the pipeline run to a fixed point",
      9,
      [{ passes: passesUnderTest, strategy: "fixpoint" }],
    ],
  ];

describe.each(suites)(
  "generated programs behave the same after optimization, %s",
  (_name, chunks, configurations) => {
    const applied = new Map<string, number>();
    const starts = Array.from({ length: chunks }, (_unused, index) => index * CHUNK);
    it.each(starts)("seeds from %i", { timeout: 120_000 }, async (first) => {
      // The work below is synchronous. Give the worker a turn to talk to the runner first.
      await new Promise((resolve) => setTimeout(resolve, 0));
      compareRuns(first, CHUNK, configurations, applied);
    });

    it("applied every optimization", () => {
      for (const optimization of OPTIMIZATIONS) {
        // In the pipeline, inline runs first and takes the calls that
        // hoist-reuse would have looked at. It still applies on its own.
        if (optimization === "hoist-reuse" && configurations.length === 1) continue;
        expect(applied.get(optimization) ?? 0, optimization).toBeGreaterThanOrEqual(5);
      }
    });
  },
);
