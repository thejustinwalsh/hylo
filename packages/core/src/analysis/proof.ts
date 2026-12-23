// Proof traces (the audit's "maximum effort before skip" backbone, CONTRIBUTING.md). A
// candidate is never silently dropped: every considered candidate carries the
// stages of proof that were attempted, each stage's result, and for a skip the
// exact predicate that blocked it. "cannot prove" with no blocking detail is not
// acceptable. The trace is the structured evidence the project-3 linter renders and
// the record an optimization change reports its candidate-coverage delta against.

export type ProofStageResult = "pass" | "fail" | "n/a";

export interface ProofStage {
  /** The proof tier attempted, e.g. "local-escape", "reflective-observation". */
  readonly stage: string;
  readonly result: ProofStageResult;
  /** Why the stage passed, failed, or did not apply. */
  readonly detail: string;
}

export interface ProofTrace {
  readonly stages: readonly ProofStage[];
  /** Present iff the candidate was skipped: the exact predicate that blocked it. */
  readonly blockingPredicate?: string;
}

/** Accumulates proof stages, then finalizes as an applied or a blocked trace. */
export class ProofBuilder {
  private readonly stages: ProofStage[] = [];

  pass(stage: string, detail: string): this {
    this.stages.push({ stage, result: "pass", detail });
    return this;
  }

  fail(stage: string, detail: string): this {
    this.stages.push({ stage, result: "fail", detail });
    return this;
  }

  na(stage: string, detail: string): this {
    this.stages.push({ stage, result: "n/a", detail });
    return this;
  }

  /** Finalize a candidate that was optimized. */
  applied(): ProofTrace {
    return { stages: [...this.stages] };
  }

  /** Finalize a candidate that was skipped, recording the blocking predicate. */
  blocked(predicate: string): ProofTrace {
    return { stages: [...this.stages], blockingPredicate: predicate };
  }
}
