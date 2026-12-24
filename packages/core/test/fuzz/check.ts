/**
 * Compare a generated program with what the optimizer makes of it.
 *
 * One program is checked under many configurations: each pass alone, the
 * default pipeline, the pipeline run to a fixed point, passes in a random
 * order, the pipeline run on its own output, and all of these again on a
 * minified copy of the program. Every configuration must leave the trace of
 * the run unchanged, with no fuse and with the fuse set to throw at points
 * along the run.
 */
import { createRequire } from "node:module";
import { createStradaOracle } from "../../../oracle-strada/src/index.ts";
import { optimizationPassesAssuming } from "../../src/default-passes.ts";
import type { Pass } from "../../src/pass.ts";
import { transform } from "../../src/transform.ts";
import {
  generate,
  type GeneratorOptions,
  optionsForSeed,
  type Program,
  Random,
  render,
} from "./generator.ts";
import { run } from "./harness.ts";

export interface Configuration {
  readonly name: string;
  readonly passes: readonly Pass[];
  readonly strategy?: "fixpoint";
  /** Run the passes again on their own output. */
  readonly twice?: boolean;
  /** Minify the program first, and compare with the minified program. */
  readonly minify?: boolean;
}

export interface Failure {
  readonly configuration: string;
  /** The fuse length that showed the difference. Zero is a run with no fuse. */
  readonly fuse: number;
  readonly expected: string;
  readonly actual: string;
  readonly source: string;
  readonly optimized: string;
}

export interface CheckResult {
  readonly failure?: Failure;
  /** The reference run did not end, so nothing was compared. */
  readonly skipped: boolean;
  /** How often each optimization was applied, over all configurations. */
  readonly applied: Map<string, number>;
  readonly runs: number;
}

const STRICT_PASSES = optimizationPassesAssuming({});
const TRUSTING_PASSES = optimizationPassesAssuming({ builtinPrototypes: true });
/** The passes that do more when the caller vouches for the built-in prototypes. */
const TRUSTING_ONLY = new Set([
  "shape-stabilization",
  "command-buffer-sroa",
  "scratch-elision",
  "loop-bound-cache",
]);

interface Minifier {
  transformSync(code: string, options: Record<string, unknown>): { code: string };
}
let minifier: Minifier | undefined;

/** esbuild is a dependency of Vite, which the repository already installs for its tests. */
function minify(javascript: string): string {
  if (!minifier) {
    const require = createRequire(import.meta.url);
    minifier = createRequire(require.resolve("vite"))("esbuild") as Minifier;
  }
  return minifier.transformSync(javascript, { minify: true, target: "esnext", loader: "js" }).code;
}

function shuffled<T>(items: readonly T[], random: Random): T[] {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index--) {
    const other = random.int(index + 1);
    [out[index], out[other]] = [out[other]!, out[index]!];
  }
  return out;
}

/**
 * Every configuration a program is checked under. A program that changes the
 * built-in prototypes is not given to the trusting passes: their caller has
 * promised that no such change is made.
 */
export function configurationsFor(options: GeneratorOptions): Configuration[] {
  const random = new Random(options.seed ^ 0xc0ffee);
  const out: Configuration[] = [
    { name: "emit only", passes: [] },
    { name: "default", passes: STRICT_PASSES },
    { name: "default, fixpoint", passes: STRICT_PASSES, strategy: "fixpoint" },
    { name: "default, twice", passes: STRICT_PASSES, twice: true },
    { name: "default, minified", passes: STRICT_PASSES, minify: true },
    {
      name: "default, minified, fixpoint",
      passes: STRICT_PASSES,
      minify: true,
      strategy: "fixpoint",
    },
    ...STRICT_PASSES.map((pass) => ({ name: `only ${pass.name}`, passes: [pass] })),
  ];
  for (let index = 0; index < 2; index++) {
    const subset = shuffled(STRICT_PASSES, random).slice(0, random.int(STRICT_PASSES.length) + 1);
    out.push({ name: `order ${subset.map((pass) => pass.name).join(">")}`, passes: subset });
  }
  if (!options.hostilePrototypes) {
    out.push(
      { name: "trusting", passes: TRUSTING_PASSES },
      { name: "trusting, fixpoint", passes: TRUSTING_PASSES, strategy: "fixpoint" },
      { name: "trusting, minified", passes: TRUSTING_PASSES, minify: true },
      { name: "trusting, twice", passes: TRUSTING_PASSES, twice: true },
      ...TRUSTING_PASSES.filter((pass) => TRUSTING_ONLY.has(pass.name)).map((pass) => ({
        name: `trusting only ${pass.name}`,
        passes: [pass],
      })),
    );
    const subset = shuffled(TRUSTING_PASSES, random).slice(0, random.int(6) + 2);
    out.push({
      name: `trusting order ${subset.map((pass) => pass.name).join(">")}`,
      passes: subset,
    });
  }
  return out;
}

/** The fuse lengths to try for a run of `ticks` points: all of a short run, a sample of a long one. */
function fuses(ticks: number, random: Random, limit: number): number[] {
  if (ticks <= 0 || ticks >= 20000) return [];
  if (ticks <= limit) return Array.from({ length: ticks }, (_unused, index) => index + 1);
  const chosen = new Set<number>([1, ticks]);
  while (chosen.size < limit) chosen.add(random.int(ticks) + 1);
  return [...chosen].sort((a, b) => a - b);
}

function optimize(
  code: string,
  fileName: string,
  configuration: Configuration,
  applied: Map<string, number>,
): string {
  const options = {
    createOracle: createStradaOracle,
    passes: configuration.passes,
    ...(configuration.strategy ? { strategy: configuration.strategy } : {}),
  };
  let result = transform({ code, fileName }, options);
  const count = (decisions: typeof result.decisions): void => {
    for (const decision of decisions) {
      if (decision.status !== "applied") continue;
      applied.set(decision.optimization, (applied.get(decision.optimization) ?? 0) + 1);
    }
  };
  count(result.decisions);
  if (configuration.twice) {
    result = transform({ code: result.code, fileName: "again.js" }, options);
    count(result.decisions);
  }
  return result.code;
}

export interface CheckOptions {
  /** How many fuse lengths to try for each configuration. */
  readonly fuseLimit?: number;
  /** Check only these configurations. */
  readonly only?: (configuration: Configuration) => boolean;
  /**
   * Check the default pipeline and this many other configurations, chosen by
   * the seed. A short run then covers every configuration across its seeds.
   */
  readonly sample?: number;
}

/**
 * Check one program text. JavaScript is compared with the source as written,
 * so the emit step is checked too. TypeScript is compared with the compiler's
 * own output for it.
 */
export function checkSource(
  source: string,
  options: GeneratorOptions,
  check: CheckOptions = {},
): CheckResult {
  const applied = new Map<string, number>();
  const fileName = options.typed ? "probe.ts" : "probe.js";
  const plain = options.typed
    ? transform({ code: source, fileName }, { createOracle: createStradaOracle }).code
    : source;
  let runs = 0;
  const references = new Map<string, { trace: string; fuseTraces: Map<number, string> } | null>();
  const reference = (javascript: string) => {
    let known = references.get(javascript);
    if (known === undefined) {
      const first = run(javascript);
      runs++;
      known = /\n(timeout|did not run: .*|finish failed)\n$/.test(first.trace)
        ? null
        : { trace: first.trace, fuseTraces: new Map() };
      if (known) {
        const random = new Random(options.seed ^ 0xf05e);
        for (const fuse of fuses(first.ticks, random, check.fuseLimit ?? 8)) {
          known.fuseTraces.set(fuse, run(javascript, { fuse }).trace);
          runs++;
        }
      }
      references.set(javascript, known);
    }
    return known;
  };
  if (reference(plain) === null) return { skipped: true, applied, runs };

  let minified: string | undefined;
  let configurations = configurationsFor(options);
  if (check.sample !== undefined) {
    // Always the plain emit, the default passes and, where it applies, the trusting passes.
    const fixed = new Set(["emit only", "default", "trusting"]);
    const others = configurations.filter((configuration) => !fixed.has(configuration.name));
    const picked = shuffled(others, new Random(options.seed ^ 0x5a3b1e)).slice(0, check.sample);
    configurations = [
      ...configurations.filter((configuration) => fixed.has(configuration.name)),
      ...picked,
    ];
  }
  for (const configuration of configurations) {
    if (check.only && !check.only(configuration)) continue;
    // TypeScript's own output is the reference, so emitting it again shows nothing.
    if (configuration.passes.length === 0 && options.typed) continue;
    let input = source;
    let inputName = fileName;
    let base = plain;
    if (configuration.minify) {
      minified ??= minify(plain);
      input = minified;
      inputName = "probe.min.js";
      base = minified;
    }
    const expected = reference(base);
    if (expected === null) continue;
    let optimized: string;
    try {
      optimized = optimize(input, inputName, configuration, applied);
    } catch (error) {
      return {
        failure: {
          configuration: configuration.name,
          fuse: 0,
          expected: expected.trace,
          actual: `optimizer threw: ${error instanceof Error ? error.stack : String(error)}`,
          source: input,
          optimized: "",
        },
        skipped: false,
        applied,
        runs,
      };
    }
    if (optimized === base) continue;
    const attempts: [number, string][] = [[0, expected.trace], ...expected.fuseTraces];
    for (const [fuse, wanted] of attempts) {
      const actual = run(optimized, { fuse }).trace;
      runs++;
      if (actual !== wanted) {
        return {
          failure: {
            configuration: configuration.name,
            fuse,
            expected: wanted,
            actual,
            source: input,
            optimized,
          },
          skipped: false,
          applied,
          runs,
        };
      }
    }
  }
  return { skipped: false, applied, runs };
}

export function programForSeed(seed: number): Program {
  return generate(optionsForSeed(seed));
}

export function checkSeed(seed: number, check: CheckOptions = {}): CheckResult {
  const program = programForSeed(seed);
  return checkSource(render(program), program.options, check);
}

/** The first lines on which two traces differ, for a failure report. */
export function firstDifference(expected: string, actual: string): string {
  const [a, b] = [expected.split("\n"), actual.split("\n")];
  let index = 0;
  while (index < a.length && index < b.length && a[index] === b[index]) index++;
  const context = a.slice(Math.max(0, index - 3), index).map((line) => `    ${line}`);
  return [...context, `  - ${a[index] ?? "<end>"}`, `  + ${b[index] ?? "<end>"}`].join("\n");
}
