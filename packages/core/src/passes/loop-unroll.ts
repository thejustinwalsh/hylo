import * as ts from "typescript";
import type { Artifact } from "../artifact.ts";
import type { Pass } from "../pass.ts";
import { recordDecision, siteOf } from "../artifact.ts";
import { ProofBuilder } from "../analysis/proof.ts";
import {
  isDirectEval,
  requiresReference,
  unchangedSince,
  valueSymbol,
} from "../analysis/references.ts";
import { integerConstantValue, numberExpression } from "../analysis/constant.ts";
import { isLetList } from "../analysis/evidence.ts";
import { isInsideNoTransform, isNoTransformRoot } from "../analysis/no-transform.ts";
import { buildCandidateIndex } from "../analysis/candidates.ts";
import { loopProfitability, rankByProfitability } from "../analysis/profitability.ts";

// Loop unrolling (spec 11.3). Unroll a `for` loop whose trip count is a small
// static constant, replacing it with the body repeated for each concrete index.
// This removes the loop overhead and, more usefully, turns the index into a
// constant so the headline analyses downstream see straight-line code. three.js
// already hand-unrolls its matrix math, so the target is the app-level loops it did
// not, and the pass records the ones it found unrollable.
//
// Sound preconditions, all required: a `let i = <int>` init, a condition
// `i < N` or `i <= N` with N a proven local integer constant, a `+1` step (`i++`,
// `++i`, `i += 1`, or `i += STEP` where STEP proves to 1), a resulting trip count
// in [0, MAX], and a body that never breaks, continues, reassigns the index, or
// captures it in a closure. Outside that, a static loop too large to unroll is
// recorded as a lint.

const MAX_UNROLL = 8;

interface UnrollPlan {
  readonly statement: ts.ForStatement;
  readonly indexSymbol: ts.Symbol;
  readonly start: number;
  readonly count: number;
}

/** A `+1` step on the index: `i++`, `++i`, or `i += 1`. */
function isUnitIncrement(
  expr: ts.Expression | undefined,
  index: ts.Identifier,
  checker: ts.TypeChecker,
): boolean {
  if (!expr) return false;
  if (
    (ts.isPostfixUnaryExpression(expr) || ts.isPrefixUnaryExpression(expr)) &&
    expr.operator === ts.SyntaxKind.PlusPlusToken &&
    ts.isIdentifier(expr.operand) &&
    expr.operand.text === index.text
  ) {
    return true;
  }
  if (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
    ts.isIdentifier(expr.left) &&
    expr.left.text === index.text &&
    integerConstantValue(expr.right, checker) === 1
  ) {
    return true;
  }
  return false;
}

function bodyBlocker(
  body: ts.Statement,
  indexSymbol: ts.Symbol,
  checker: ts.TypeChecker,
): string | undefined {
  let blocked: string | undefined;
  let functionDepth = 0;
  const visit = (node: ts.Node): void => {
    if (blocked) return;
    if (isDirectEval(node)) {
      blocked = "direct eval can access the loop index";
      return;
    }
    if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
      blocked = "loop body breaks or continues";
      return;
    }
    if (ts.isFunctionLike(node)) functionDepth++;
    if (ts.isIdentifier(node) && valueSymbol(node, checker) === indexSymbol) {
      if (functionDepth > 0) blocked = "loop body captures the index in a closure";
      else if (requiresReference(node)) blocked = "loop body reassigns the index";
    }
    node.forEachChild(visit);
    if (ts.isFunctionLike(node)) functionDepth--;
  };
  visit(body);
  return blocked;
}

// A loop with the unroll shape (`let i = <int>`; `i < / <= X`) is a candidate;
// `{}` means "not even the right shape" (not recorded), `blocked` means "a candidate
// that bailed" (recorded with the exact predicate), `plan` means "unroll it".
function planUnroll(
  loop: ts.ForStatement,
  checker: ts.TypeChecker,
): { plan?: UnrollPlan; blocked?: string } {
  const init = loop.initializer;
  if (!init || !ts.isVariableDeclarationList(init)) return {};
  if (!isLetList(init)) return {};
  if (init.declarations.length !== 1) return {};
  const decl = init.declarations[0]!;
  if (!ts.isIdentifier(decl.name) || !decl.initializer) return {};
  const start = integerConstantValue(decl.initializer, checker);
  if (start === undefined) return {};
  const index = decl.name;

  const cond = loop.condition;
  if (!cond || !ts.isBinaryExpression(cond)) return {};
  if (!ts.isIdentifier(cond.left) || cond.left.text !== index.text) return {};
  const op = cond.operatorToken.kind;
  if (op !== ts.SyntaxKind.LessThanToken && op !== ts.SyntaxKind.LessThanEqualsToken) {
    return {};
  }

  const indexSymbol = checker.getSymbolAtLocation(index);
  if (!indexSymbol) return { blocked: "loop index symbol is unresolved" };
  if (!isUnitIncrement(loop.incrementor, index, checker)) {
    return { blocked: "loop step is not +1 (i++/++i/i += 1)" };
  }
  const bound = integerConstantValue(cond.right, checker);
  if (bound === undefined) {
    return { blocked: "trip-count bound is not a proven integer literal or local constant" };
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(bound)) {
    return { blocked: "loop bounds leave the safe integer range for unit increments" };
  }
  let count = op === ts.SyntaxKind.LessThanToken ? bound - start : bound - start + 1;
  if (count < 0) count = 0;
  const blocked = bodyBlocker(loop.statement, indexSymbol, checker);
  if (blocked) return { blocked };
  if (count > MAX_UNROLL) {
    return { blocked: `static trip count ${count} exceeds the unroll limit of ${MAX_UNROLL}` };
  }
  return { plan: { statement: loop, indexSymbol, start, count } };
}

export const loopUnrollPass: Pass = {
  name: "loop-unroll",
  transformer: (artifact: Artifact) => (context) => (sourceFile) => {
    const checker = artifact.oracle.checker;
    const { factory } = context;
    const candidateIndex = buildCandidateIndex(sourceFile, checker);

    const plans = new Map<ts.ForStatement, UnrollPlan>();
    const unchanged = unchangedSince(artifact.sourceFile, sourceFile);
    const collect = (): void => {
      for (const candidate of rankByProfitability(candidateIndex.loops, loopProfitability)) {
        const node = candidate.node;
        if (!ts.isForStatement(node)) continue;
        if (isInsideNoTransform(node, artifact.noTransformNodes)) continue;
        // The plan reads the loop as parsed, so the loop must still be that.
        if (!unchanged(node)) continue;
        const { plan, blocked } = planUnroll(node, checker);
        const profitability = loopProfitability(candidate);
        if (plan) {
          plans.set(node, plan);
          recordDecision(artifact, {
            site: siteOf(node),
            optimization: "loop-unroll",
            status: "applied",
            reason: "unrolled a static small-trip-count loop",
            evidence: { tripCount: plan.count, profitability },
            proof: new ProofBuilder()
              .pass("enumerate", "static-shape for loop")
              .pass(
                "profitability",
                `score ${profitability.score}: ${profitability.reasons.join(", ")}`,
              )
              .pass("unrollable", `trip count ${plan.count} within the unroll limit, body safe`)
              .applied(),
          });
        } else if (blocked !== undefined) {
          recordDecision(artifact, {
            site: siteOf(node),
            optimization: "loop-unroll",
            status: "skipped",
            reason: blocked,
            evidence: { tier: 4, profitability },
            proof: new ProofBuilder()
              .pass("enumerate", "static-shape for loop")
              .pass(
                "profitability",
                `score ${profitability.score}: ${profitability.reasons.join(", ")}`,
              )
              .fail("unrollable", blocked)
              .blocked(blocked),
          });
        }
      }
    };
    collect();
    if (plans.size === 0) return sourceFile;

    const substitute = (
      body: ts.Statement,
      indexSymbol: ts.Symbol,
      value: number,
    ): ts.Statement => {
      const visitor: ts.Visitor = (n) => {
        if (ts.isShorthandPropertyAssignment(n) && valueSymbol(n.name, checker) === indexSymbol) {
          return factory.createPropertyAssignment(n.name, numberExpression(factory, value));
        }
        if (ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === indexSymbol) {
          return numberExpression(factory, value);
        }
        return ts.visitEachChild(n, visitor, context);
      };
      const visited = ts.visitNode(body, visitor, ts.isStatement)!;
      return ts.isBlock(visited) ? visited : factory.createBlock([visited], true);
    };

    const visit: ts.Visitor = (node) => {
      if (isNoTransformRoot(node, artifact.noTransformNodes)) return node;
      if (ts.isForStatement(node)) {
        const plan = plans.get(node);
        if (plan) {
          const iterations: ts.Statement[] = [];
          for (let k = 0; k < plan.count; k++) {
            iterations.push(
              substitute(
                plan.statement.statement,
                plan.indexSymbol,
                k === 0 ? plan.start : plan.start + k,
              ),
            );
          }
          return factory.createBlock(iterations, true);
        }
      }
      return ts.visitEachChild(node, visit, context);
    };

    return ts.visitEachChild(sourceFile, visit, context);
  },
};
