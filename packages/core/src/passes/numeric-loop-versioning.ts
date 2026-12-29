import { recordDecision } from "../artifact.ts";
import type { Expression, Identifier } from "../ast/index.ts";
import {
  hasAccumulatingLoop,
  rewriteAccumulatingLoops,
  type AccumulatingLoop,
} from "../ast/from-typescript.ts";
import { unchangedSince } from "../analysis/references.ts";
import { ProofBuilder } from "../analysis/proof.ts";
import { DEFAULT_SBBV_VERSION_BUDGET } from "../config.ts";
import type { Pass } from "../pass.ts";

const arithmetic = new Set(["+", "-", "*", "/"]);
const maxInputs = 3;
const maxExpressionNodes = 32;

function numericInputs(loop: AccumulatingLoop): readonly Identifier[] | string {
  if (!loop.accumulatorIsPriorLet)
    return "accumulator is not an initialized let immediately before the loop";
  if (!loop.indexIsLet) return "loop index is not a single let binding";
  if (!loop.indexStartsAtZero) return "loop index is not initialized to literal zero";
  if (!loop.stepIncrementsIndex) return "loop step is not a unit increment of its index";
  if (!loop.bound) return "loop condition is not index < parameter";
  if (loop.bindingOf(loop.bound) !== "parameter") return "loop bound is not a local parameter";

  const inputs = new Map([[loop.bound.text, loop.bound]]);
  let remaining = maxExpressionNodes;
  function pureNumber(expression: Expression): boolean {
    if (--remaining < 0) return false;
    switch (expression.kind) {
      case "NumericLiteral":
        return true;
      case "ParenthesizedExpression":
        return pureNumber(expression.expression);
      case "PrefixUnaryExpression":
        return (
          (expression.operator === "+" || expression.operator === "-") &&
          pureNumber(expression.operand)
        );
      case "BinaryExpression":
        return (
          arithmetic.has(expression.operator) &&
          pureNumber(expression.left) &&
          pureNumber(expression.right)
        );
      case "Identifier": {
        const binding = loop.bindingOf(expression);
        if (!binding) return false;
        if (binding === "parameter") inputs.set(expression.text, expression);
        return true;
      }
      default:
        return false;
    }
  }
  const numeric = pureNumber(loop.update);
  if (remaining < 0 || inputs.size > maxInputs)
    return "loop exceeds the numeric version code-size budget";
  if (!numeric)
    return "loop update uses something besides numeric literals, local bindings and pure arithmetic";
  return [...inputs.values()];
}

/** Guard loop inputs and normalize them to Numbers so Static Hermes can use
 * double operations throughout the loop. Keep the original for other values. */
export const numericLoopVersioningPass: Pass = {
  name: "numeric-loop-versioning",
  mayApply: (source, fileName) =>
    ["for", "let", "++", "+="].every((token) => source.includes(token)) &&
    hasAccumulatingLoop(source, fileName),
  transformer: (artifact) => {
    // Repeated passes must not recalculate the per-function budget on their own output.
    if (artifact.optimizationRound !== 1) return () => (sourceFile) => sourceFile;
    const versions = new WeakMap<object, number>();
    return rewriteAccumulatingLoops(
      artifact,
      (current) => unchangedSince(artifact.sourceFile, current),
      (loop) => {
        const inputs = numericInputs(loop);
        const used = versions.get(loop.functionBody) ?? 0;
        const skipped =
          typeof inputs === "string"
            ? inputs
            : used >= DEFAULT_SBBV_VERSION_BUDGET
              ? "function reached its loop version budget"
              : undefined;
        const proof = new ProofBuilder().pass("enumerate", "counted loop with a local += update");
        recordDecision(artifact, {
          site: loop.site,
          optimization: numericLoopVersioningPass.name,
          status: skipped ? "skipped" : "applied",
          reason: skipped ?? "guarded numeric locals with the original loop as fallback",
          proof: skipped
            ? proof.fail("numeric-version", skipped).blocked(skipped)
            : proof
                .pass(
                  "numeric-version",
                  "primitive Number guard and effect-free numeric recurrence",
                )
                .applied(),
        });
        if (skipped || typeof inputs === "string") return;
        versions.set(loop.functionBody, used + 1);
        return inputs;
      },
    );
  },
};
