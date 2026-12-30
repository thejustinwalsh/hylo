import { performance } from "node:perf_hooks";
import type { OracleFactory } from "./oracle.ts";
import type { HyloConfig } from "./config.ts";
import { resolveConfig } from "./config.ts";
import type { Pass } from "./pass.ts";
import type { DecisionRecord } from "./decision.ts";
import type { ModuleGraph } from "./analysis/module-graph.ts";
import { identityPass } from "./pass.ts";
import { lower } from "./lower.ts";
import { emit, type EmitOutput } from "./emit.ts";
import { composeSourceMaps } from "./sourcemap.ts";
import type { P2FactExport, P2RoundFact } from "./p2-facts.ts";
import { buildP2FactExport } from "./p2-facts.ts";
import type { ShaderFactExport } from "./shader-facts.ts";
import { buildShaderFactExport } from "./shader-facts.ts";
import type { P1ExecutableExport, P1ExecutableExportOptions } from "./p2-executable.ts";
import { buildP1ExecutableExport } from "./p2-executable.ts";

/**
 * One file to transform. The passes take it to be evaluated the way a bundler
 * evaluates a file: as an ES module, a CommonJS module or a function body. Its
 * top-level names are then its own, and other files reach only what it
 * exports. A classic script that shares its top-level names with other
 * scripts through the global scope is outside this contract.
 */
export interface TransformInput {
  readonly code: string;
  readonly fileName: string;
}

export interface TransformOptions {
  /** Injected by the host adapter; keeps the core free of any concrete checker. */
  readonly createOracle: OracleFactory;
  /** Defaults to the identity pass. Supply the optimization passes in execution order. */
  readonly passes?: readonly Pass[];
  /** Scope and AST no-touch config. */
  readonly config?: Partial<HyloConfig>;
  /** Single pass by default; fixpoint reruns the pipeline until no new applies. */
  readonly strategy?: "single" | "fixpoint";
  /** Maximum fixpoint rounds. Defaults to 3. */
  readonly maxRounds?: number;
  /** JavaScript by default. TypeScript keeps annotations and returns no source map. */
  readonly output?: EmitOutput;
  /** Optional P1 executable export for the native P2 compiler path. */
  readonly p2Executable?: P1ExecutableExportOptions;
}

export interface TransformRoundTiming {
  readonly round: number;
  readonly oracleMs: number;
  readonly lowerMs: number;
  readonly emitMs: number;
  readonly totalMs: number;
  readonly decisions: number;
  readonly applied: number;
  readonly skipped: number;
}

export interface TransformTiming {
  readonly totalMs: number;
  readonly rounds: readonly TransformRoundTiming[];
}

export interface TransformResult {
  readonly code: string;
  readonly map: string | undefined;
  readonly decisions: readonly DecisionRecord[];
  readonly rounds: number;
  readonly timings: TransformTiming;
  readonly p2Facts: P2FactExport;
  readonly shaderFacts: ShaderFactExport;
  readonly p2Executable: P1ExecutableExport | undefined;
}

/**
 * The single entry point every host adapter calls. oracle -> lower -> passes ->
 * emit. The oracle is always disposed.
 */
function transformRound(
  input: TransformInput,
  options: TransformOptions,
  round: number,
): TransformResult {
  const start = performance.now();
  const oracleStart = performance.now();
  const oracle = options.createOracle(input);
  const oracleMs = performance.now() - oracleStart;
  let code = "";
  let map: string | undefined;
  let decisions: readonly DecisionRecord[] = [];
  let lowerMs = 0;
  let emitMs = 0;
  let moduleGraph: ModuleGraph | undefined;
  let p2Executable: P1ExecutableExport | undefined;
  try {
    const lowerStart = performance.now();
    const resolvedConfig = resolveConfig(options.config);
    const artifact = lower(oracle, options.config, { optimizationRound: round });
    moduleGraph = artifact.moduleGraph;
    p2Executable = options.p2Executable
      ? buildP1ExecutableExport(
          artifact,
          options.p2Executable,
          resolvedConfig.simdTypes,
          resolvedConfig.sbbvVersionBudget,
        )
      : undefined;
    lowerMs = performance.now() - lowerStart;
    const passes = options.passes ?? [identityPass];
    const emitStart = performance.now();
    const result = emit(artifact, passes, options.output);
    emitMs = performance.now() - emitStart;
    code = result.code;
    map = result.map;
    decisions = result.decisions;
  } finally {
    oracle.dispose();
  }
  const timing: TransformRoundTiming = {
    round,
    oracleMs,
    lowerMs,
    emitMs,
    totalMs: performance.now() - start,
    decisions: decisions.length,
    applied: appliedCount(decisions),
    skipped: decisions.filter((decision) => decision.status === "skipped").length,
  };
  const timings: TransformTiming = { totalMs: timing.totalMs, rounds: [timing] };
  if (!moduleGraph) {
    throw new Error("p2 fact export requires a lowered module graph");
  }
  const p2Rounds: P2RoundFact[] = [{ round, moduleGraph, timing }];
  return {
    code,
    map,
    decisions,
    rounds: round,
    timings,
    p2Facts: buildP2FactExport(p2Rounds, decisions, timings),
    shaderFacts: buildShaderFactExport(decisions),
    p2Executable,
  };
}

function appliedCount(decisions: readonly DecisionRecord[]): number {
  return decisions.filter((decision) => decision.status === "applied").length;
}

export function transform(input: TransformInput, options: TransformOptions): TransformResult {
  if (options.strategy !== "fixpoint") return transformRound(input, options, 1);

  const start = performance.now();
  const maxRounds = Math.max(1, options.maxRounds ?? 3);
  let current = input;
  let map: string | undefined;
  const decisions: DecisionRecord[] = [];
  const roundTimings: TransformRoundTiming[] = [];
  const p2Rounds: P2RoundFact[] = [];
  let code = input.code;
  let rounds = 0;
  let p2Executable: P1ExecutableExport | undefined;

  for (let round = 1; round <= maxRounds; round++) {
    const result = transformRound(current, options, round);
    rounds = round;
    code = result.code;
    // Each round maps to the code of the round before. Chain them, so the
    // final map still points at the caller's source.
    map =
      map !== undefined && result.map !== undefined
        ? composeSourceMaps(map, result.map)
        : round === 1
          ? result.map
          : undefined;
    decisions.push(...result.decisions);
    roundTimings.push(...result.timings.rounds);
    p2Rounds.push(...result.p2Facts.rounds);
    p2Executable = result.p2Executable;
    if (appliedCount(result.decisions) === 0) break;
    current = { code: result.code, fileName: input.fileName };
  }

  const timings: TransformTiming = { totalMs: performance.now() - start, rounds: roundTimings };
  return {
    code,
    map,
    decisions,
    rounds,
    timings,
    p2Facts: buildP2FactExport(p2Rounds, decisions, timings),
    shaderFacts: buildShaderFactExport(decisions),
    p2Executable,
  };
}
