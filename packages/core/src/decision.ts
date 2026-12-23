import type { ProofTrace } from "./analysis/proof.ts";

/**
 * The record every pass writes whether it applied or skipped. The seam to the
 * project-3 linter. Carries a human reason, optional structured evidence, and the
 * proof trace (the stages attempted and, for a skip, the exact blocking predicate)
 * per the "maximum effort before skip" contract.
 */
export interface DecisionRecord {
  readonly site: {
    fileName: string;
    pos: number;
    end: number;
    line: number;
    column: number;
    /** Outermost -> innermost lexical scope names at the decision site. */
    scopePath: readonly string[];
  };
  readonly optimization: string;
  readonly status: "applied" | "skipped";
  readonly reason: string;
  readonly evidence?: unknown;
  readonly proof?: ProofTrace;
  readonly planner?: {
    readonly candidateId: string;
    readonly round: number;
    readonly outcome: "applied" | "skipped" | "would-apply" | "shadowed";
    readonly moduleId?: string;
    readonly originChain?: readonly string[];
    readonly shadowedBy?: string;
  };
}
