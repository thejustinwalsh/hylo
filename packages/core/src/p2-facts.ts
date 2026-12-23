import type { DecisionRecord } from "./decision.ts";
import type { ModuleGraph } from "./analysis/module-graph.ts";
import type { TransformRoundTiming, TransformTiming } from "./transform.ts";

export const P2_FACTS_SCHEMA_VERSION = "hylo.p2-facts.v1";

export type P2FactKind =
  | "aggregate-scalarization"
  | "call-inline"
  | "cleanup"
  | "loop"
  | "object-shape"
  | "reuse"
  | "unknown";

export interface P2RoundFact {
  readonly round: number;
  readonly moduleGraph: ModuleGraph;
  readonly timing: TransformRoundTiming;
}

export interface P2CandidateFact {
  readonly candidateId: string;
  readonly kind: P2FactKind;
  readonly optimization: string;
  readonly status: DecisionRecord["status"];
  readonly site: DecisionRecord["site"];
  readonly reason: string;
  readonly round: number;
  readonly moduleId?: string;
  readonly originChain: readonly string[];
  readonly proofStages: NonNullable<DecisionRecord["proof"]>["stages"];
  readonly blockingPredicate?: string;
  readonly evidence?: unknown;
}

export interface P2FactExport {
  readonly schemaVersion: typeof P2_FACTS_SCHEMA_VERSION;
  readonly rounds: readonly P2RoundFact[];
  readonly totals: {
    readonly candidates: number;
    readonly applied: number;
    readonly skipped: number;
  };
  readonly timings: TransformTiming;
  readonly candidates: readonly P2CandidateFact[];
}

export function p2FactKind(optimization: string): P2FactKind {
  if (optimization === "inline") return "call-inline";
  if (
    optimization === "scratch-elision" ||
    optimization === "tuple-sroa" ||
    optimization === "command-buffer-sroa" ||
    optimization === "return-local-scalarization"
  ) {
    return "aggregate-scalarization";
  }
  if (optimization === "shape-stabilization") return "object-shape";
  if (optimization === "loop-bound-cache" || optimization === "loop-unroll") return "loop";
  if (optimization === "hoist-reuse") return "reuse";
  if (optimization === "constant-fold" || optimization === "dead-code-elimination") {
    return "cleanup";
  }
  return "unknown";
}

function toCandidateFact(decision: DecisionRecord): P2CandidateFact {
  return {
    candidateId: decision.planner?.candidateId ?? `${decision.optimization}:${decision.site.pos}`,
    kind: p2FactKind(decision.optimization),
    optimization: decision.optimization,
    status: decision.status,
    site: decision.site,
    reason: decision.reason,
    round: decision.planner?.round ?? 1,
    ...(decision.planner?.moduleId ? { moduleId: decision.planner.moduleId } : {}),
    originChain: decision.planner?.originChain ?? [],
    proofStages: decision.proof?.stages ?? [],
    ...(decision.proof?.blockingPredicate
      ? { blockingPredicate: decision.proof.blockingPredicate }
      : {}),
    ...(decision.evidence === undefined ? {} : { evidence: decision.evidence }),
  };
}

export function buildP2FactExport(
  rounds: readonly P2RoundFact[],
  decisions: readonly DecisionRecord[],
  timings: TransformTiming,
): P2FactExport {
  return {
    schemaVersion: P2_FACTS_SCHEMA_VERSION,
    rounds,
    totals: {
      candidates: decisions.length,
      applied: decisions.filter((decision) => decision.status === "applied").length,
      skipped: decisions.filter((decision) => decision.status === "skipped").length,
    },
    timings,
    candidates: decisions.map(toCandidateFact),
  };
}
