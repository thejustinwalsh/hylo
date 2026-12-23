import type { CallCandidate, LoopCandidate, ObjectAllocationCandidate } from "./candidates.ts";

export interface ProfitabilityScore {
  readonly score: number;
  readonly reasons: readonly string[];
}

export function loopProfitability(candidate: LoopCandidate): ProfitabilityScore {
  const score = 10 + candidate.loopDepth * 5;
  return {
    score,
    reasons: [`loopDepth=${candidate.loopDepth}`, "loop body can expose constant indices"],
  };
}

export function callProfitability(candidate: CallCandidate): ProfitabilityScore {
  const score = 4 + candidate.loopDepth * 3;
  return {
    score,
    reasons: [`loopDepth=${candidate.loopDepth}`, "call removal can expose straight-line code"],
  };
}

export function objectAllocationProfitability(
  candidate: ObjectAllocationCandidate,
): ProfitabilityScore {
  const score = 6 + candidate.loopDepth * 6;
  return {
    score,
    reasons: [`loopDepth=${candidate.loopDepth}`, "allocation removal reduces temporary pressure"],
  };
}

export function rankByProfitability<T>(
  items: readonly T[],
  scoreOf: (item: T) => ProfitabilityScore,
): readonly T[] {
  return [...items].sort((a, b) => scoreOf(b).score - scoreOf(a).score);
}
