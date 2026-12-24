/**
 * A short run of the differential fuzz: see fuzz/check.ts for what one seed
 * checks, and `bun run fuzz` for a long run. A failure names its seed, which
 * `bun run fuzz -- --seed N --count 1` reproduces and shrinks.
 */
import { describe, expect, it } from "vitest";
import { checkSeed, firstDifference, programForSeed } from "./fuzz/check.ts";
import { render } from "./fuzz/generator.ts";
import { run } from "./fuzz/harness.ts";
import { shrink, shrinkWith } from "./fuzz/shrink.ts";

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

// Each test covers a few seeds, so the worker can report between them.
const CHUNK = 4;
const CHUNKS = 12;
const FIRST_SEED = 1;

describe("generated programs behave the same after optimization", () => {
  const applied = new Map<string, number>();
  const starts = Array.from({ length: CHUNKS }, (_unused, index) => FIRST_SEED + index * CHUNK);

  // Few programs let the passes that need a vouched-for prototype apply.
  // These seeds do, so the run always compares those rewrites too.
  const RARE = [51, 54, 99, 388];
  const groups = [
    ...starts.map((first) => Array.from({ length: CHUNK }, (_unused, index) => first + index)),
    RARE,
  ];

  it.each(groups)("seeds %i, %i, %i, %i", { timeout: 120_000 }, async (...seeds) => {
    for (const seed of seeds) {
      // The check is synchronous. Give the worker a turn to talk to the runner.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const result = checkSeed(seed, { sample: 3, fuseLimit: 5 });
      for (const [name, times] of result.applied) {
        applied.set(name, (applied.get(name) ?? 0) + times);
      }
      if (!result.failure) continue;
      const small = shrink(programForSeed(seed), result.failure, 150);
      expect.fail(
        `seed ${seed} differs under "${small.failure.configuration}" with fuse ${small.failure.fuse}\n` +
          `${firstDifference(small.failure.expected, small.failure.actual)}\n\n` +
          `${small.source}\noptimized to:\n\n${small.failure.optimized}\n` +
          `reproduce: bun run fuzz -- --seed ${seed} --count 1`,
      );
    }
  });

  it("applied every optimization, so the run above compared real rewrites", () => {
    for (const optimization of OPTIMIZATIONS) {
      expect(applied.get(optimization) ?? 0, optimization).toBeGreaterThan(0);
    }
  });
});

describe("the shrinker", () => {
  it("cuts a failing program down to the statements that matter", () => {
    // Stand in for an optimizer bug: a program "fails" while it still logs a tuple element.
    const program = Array.from({ length: 60 }, (_unused, index) => index + 1)
      .map((seed) => programForSeed(seed))
      .find((candidate) => /H\.log\("e", /.test(render(candidate)))!;
    const failure = { configuration: "", fuse: 0, expected: "", actual: "", optimized: "" };
    const stillFails = (_candidate: unknown, source: string) =>
      /H\.log\("e", /.test(source) && !/did not run/.test(run(source).trace)
        ? { ...failure, source }
        : undefined;
    const before = render(program);
    const small = shrinkWith(program, { ...failure, source: before }, stillFails, 400);
    expect(small.source).toMatch(/H\.log\("e", /);
    expect(small.source.split("\n").length).toBeLessThan(before.split("\n").length / 2);
    expect(small.program.units.length).toBe(1);
  });
});
