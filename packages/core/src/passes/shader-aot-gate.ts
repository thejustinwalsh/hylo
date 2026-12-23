import type { Pass } from "../pass.ts";
import { analyzeShaderAotEligibility } from "../analysis/shader-aot-eligibility.ts";

/**
 * The TSL ahead-of-time shader soundness gate (spec
 * docs/architecture.md §2, structural discovery per
 * docs/architecture.md). A probe pass: it does not
 * transform the source, it discovers material-slot assignments structurally (no
 * directive) via `findSlotAssignments`, proves their enclosing builder, and records a
 * `shader-aot-gate` DecisionRecord — `applied` when the shader's
 * emitted structure is provably invariant across runtime states (so it is safe to
 * precompile), `skipped` with a blocking predicate otherwise (so it keeps the
 * runtime TSL path).
 */
export const shaderAotGatePass: Pass = {
  name: "shader-aot-gate",
  transformer: (artifact) => {
    // Analyze once when the transformer is built (emit.ts calls this per pass),
    // recording decisions onto the artifact. The returned transformer is identity:
    // the gate observes and reports, it never rewrites.
    analyzeShaderAotEligibility(artifact);
    return () => (sourceFile) => sourceFile;
  },
};
