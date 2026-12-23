// The analysis core: escape, reflective-usage, decidable purity, and tier-3
// assertion plumbing. Every analysis is sound-first: unknowns are proof-blocked
// until a local rule, summary, path fact, or assertion makes them transparent.
// Passes consume these facts to decide whether a transform is provable,
// pattern-recognized, asserted, or only lintable (the four-tier ladder of spec
// section 10). This is the reusable asset projects 2 and 3 share.
export { isProvablyPure } from "./purity.ts";
export { integerConstantValue } from "./constant.ts";
export { localEscapes } from "./escape.ts";
export { isReflectivelyObserved, reflectiveObservations } from "./usage.ts";
export type { ReflectiveObservation } from "./usage.ts";
export {
  getAssertions,
  getDirectives,
  hasAction,
  hasAssertion,
  HYLO_ACTION_TOKENS,
  HYLO_ASSERTION_TOKENS,
} from "./assert.ts";
export type { HyloActionToken, HyloAssertionToken, HyloDirectiveSet } from "./assert.ts";
export { enclosingScope, findReferences, isMemberAccessObject } from "./references.ts";
export { ProofBuilder } from "./proof.ts";
export type { ProofStage, ProofStageResult, ProofTrace } from "./proof.ts";
export { computeSummaries } from "./summaries.ts";
export type { FunctionSummary } from "./summaries.ts";
export {
  analyzeFieldStateAfterDeclaration,
  asPlainObjectLiteral,
  referencesSymbol,
} from "./field-state.ts";
export type {
  FieldStateAnalysis,
  FieldValueState,
  FieldWrite,
  PlainObjectLiteral,
} from "./field-state.ts";
export { computeNoTransformNodes, isInsideNoTransform, isNoTransformRoot } from "./no-transform.ts";
export { buildCandidateIndex } from "./candidates.ts";
export type {
  CallCandidate,
  CandidateIndex,
  FieldWriteCandidate,
  FunctionCandidate,
  LoopCandidate,
  ObjectAllocationCandidate,
} from "./candidates.ts";
export {
  callProfitability,
  loopProfitability,
  objectAllocationProfitability,
  rankByProfitability,
} from "./profitability.ts";
export type { ProfitabilityScore } from "./profitability.ts";
