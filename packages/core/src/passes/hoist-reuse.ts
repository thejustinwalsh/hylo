import * as ts from "typescript";
import type { Artifact } from "../artifact.ts";
import type { Pass } from "../pass.ts";
import { recordDecision, siteOf } from "../artifact.ts";
import {
  findReferences,
  isAnonymousFunctionDefinition,
  isInNestedFunction,
  unchangedSince,
} from "../analysis/references.ts";
import { computeSummaries, type FunctionSummary } from "../analysis/summaries.ts";
import { ProofBuilder } from "../analysis/proof.ts";
import { isConstList } from "../analysis/evidence.ts";
import { isInsideNoTransform, isNoTransformRoot } from "../analysis/no-transform.ts";
import { buildCandidateIndex, type ObjectAllocationCandidate } from "../analysis/candidates.ts";
import {
  objectAllocationProfitability,
  rankByProfitability,
  type ProfitabilityScore,
} from "../analysis/profitability.ts";

// Hoist-to-scratch reuse (spec 11.1's "hoist them to a reused scratch outside the
// loop", the scratch tier-3 deferred from Unit 5, unlocked by the Unit 11
// interprocedural summaries). A per-iteration object that scalar replacement cannot
// touch, because it is passed to a call, can still avoid its per-iteration
// allocation when every call it reaches provably does not retain it: hoist one
// instance out of the loop and reassign its fields each iteration.
//
// Soundness: the precondition is that the object's only uses are static-property
// reads/writes and arguments to same-module callees whose matching parameter
// provably does not leak (it is read during the call, never stored, returned,
// reflected, or used as `this`). Then its identity is never observed across
// iterations, and the fields are reassigned at the top of each iteration before any
// use, so the reused instance is indistinguishable from a fresh one. A zero-trip
// loop allocates one unused scratch instead of none, which is unobservable.

interface HoistCandidate {
  readonly loop: ts.IterationStatement;
  readonly constStatement: ts.VariableStatement;
  readonly declName: ts.Identifier;
  readonly symbol: ts.Symbol;
  readonly keys: readonly string[];
  readonly keyToInit: ReadonlyMap<string, ts.Expression>;
  readonly scratchName: string;
  readonly profitability: ProfitabilityScore;
}

function plainLiteral(
  expr: ts.Expression,
): { keys: string[]; inits: Map<string, ts.Expression> } | undefined {
  let current = expr;
  while (
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  if (!ts.isObjectLiteralExpression(current)) return undefined;
  const keys: string[] = [];
  const inits = new Map<string, ts.Expression>();
  for (const prop of current.properties) {
    if (ts.isPropertyAssignment(prop)) {
      const name = prop.name;
      const key = ts.isIdentifier(name)
        ? name.text
        : ts.isStringLiteral(name)
          ? name.text
          : undefined;
      if (key === undefined || inits.has(key)) return undefined;
      // The rewrite assigns `scratch.key = value`. That needs a key it can
      // write after a dot, sets the prototype for `__proto__`, and does not
      // name an anonymous function the way a property definition does.
      if (!/^[$A-Z_a-z][$\w]*$/.test(key) || key === "__proto__") return undefined;
      if (isAnonymousFunctionDefinition(prop.initializer)) return undefined;
      keys.push(key);
      inits.set(key, prop.initializer);
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      if (inits.has(prop.name.text)) return undefined;
      keys.push(prop.name.text);
      inits.set(prop.name.text, prop.name);
    } else {
      return undefined; // spread, method, getter, setter
    }
  }
  return keys.length > 0 ? { keys, inits } : undefined;
}

/** The nearest enclosing for/while/do loop, not crossing a function boundary. */
function enclosingLoop(node: ts.Node): ts.IterationStatement | undefined {
  let current = node.parent;
  while (current && !ts.isFunctionLike(current)) {
    if (
      ts.isForStatement(current) ||
      ts.isForInStatement(current) ||
      ts.isForOfStatement(current) ||
      ts.isWhileStatement(current) ||
      ts.isDoStatement(current)
    ) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

function constStatementFor(
  allocation: ObjectAllocationCandidate,
): ts.VariableStatement | undefined {
  const declaration = allocation.declaration;
  if (!declaration) return undefined;
  const list = declaration.parent;
  if (!isConstList(list)) return undefined;
  if (list.declarations.length !== 1) return undefined;
  const statement = list.parent;
  return ts.isVariableStatement(statement) ? statement : undefined;
}

/** True when `local`'s uses are field access or non-retaining call arguments. */
function reusable(
  symbol: ts.Symbol,
  declName: ts.Identifier,
  container: ts.Node,
  checker: ts.TypeChecker,
  summaries: Map<ts.Symbol, FunctionSummary>,
  keys: readonly string[],
  declared: ts.Node,
): { ok: boolean; hasCall: boolean; reason?: string } {
  let hasCall = false;
  for (const ref of findReferences(symbol, container, checker)) {
    if (ref === declName) continue;
    // A read before the declaration has run throws. The scratch would answer it.
    if (ref.pos < declared.end) {
      return { ok: false, hasCall, reason: "used before its declaration" };
    }
    const parent = ref.parent;
    // A closure made in one iteration would see the fields of a later one.
    if (isInNestedFunction(ref, container)) {
      return { ok: false, hasCall, reason: "captured by a closure" };
    }

    if (ts.isPropertyAccessExpression(parent) && parent.expression === ref) {
      // A field the literal does not define starts each iteration undefined
      // on a fresh object, but would keep its last value on the scratch.
      if (!keys.includes(parent.name.text)) {
        return { ok: false, hasCall, reason: "uses a field the literal does not define" };
      }
      const grand = parent.parent;
      if (
        (ts.isCallExpression(grand) || ts.isNewExpression(grand)) &&
        grand.expression === parent
      ) {
        return { ok: false, hasCall, reason: "used as a method receiver" };
      }
      if (ts.isDeleteExpression(grand)) {
        return { ok: false, hasCall, reason: "shape mutated by delete" };
      }
      continue; // field read/write: safe
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === ref) {
      return { ok: false, hasCall, reason: "dynamic property access" };
    }
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.includes(ref as ts.Expression)
    ) {
      const callee = ts.isIdentifier(parent.expression)
        ? checker.getSymbolAtLocation(parent.expression)
        : undefined;
      const summary = callee ? summaries.get(callee) : undefined;
      const index = parent.arguments.indexOf(ref as ts.Expression);
      if (summary && index < summary.paramLeaks.length && !summary.paramLeaks[index]) {
        const touched = summary.paramKeys[index];
        if (!touched || [...touched].some((key) => !keys.includes(key))) {
          return { ok: false, hasCall, reason: "callee uses a field the literal does not define" };
        }
        hasCall = true;
        continue; // call that provably does not retain the argument
      }
      return { ok: false, hasCall, reason: "passed to a call that may retain it" };
    }
    return { ok: false, hasCall, reason: "escapes through a non-reusable use" };
  }
  return { ok: true, hasCall };
}

function findCandidates(
  allocations: readonly ObjectAllocationCandidate[],
  checker: ts.TypeChecker,
  summaries: Map<ts.Symbol, FunctionSummary>,
  noTransformNodes: ReadonlySet<ts.Node>,
  unchanged: (node: ts.Node) => boolean,
  usedNames: Set<string>,
): HoistCandidate[] {
  const candidates: HoistCandidate[] = [];
  let counter = 0;

  for (const allocation of rankByProfitability(allocations, objectAllocationProfitability)) {
    const node = constStatementFor(allocation);
    const decl = allocation.declaration;
    const symbol = allocation.symbol;
    if (!node || !decl || !symbol || !ts.isIdentifier(decl.name) || !decl.initializer) continue;
    if (isInsideNoTransform(node, noTransformNodes)) continue;

    const literal = plainLiteral(decl.initializer);
    const loop = enclosingLoop(node);
    // The const must be a direct statement of the loop's block body, and the
    // loop a direct statement of a block/source file, so the hoist site is
    // well-defined.
    const inLoopBlock =
      loop !== undefined &&
      ts.isBlock(loop.statement) &&
      loop.statement.statements.includes(node) &&
      loop.parent !== undefined &&
      (ts.isBlock(loop.parent) || ts.isSourceFile(loop.parent));
    if (literal && loop && inLoopBlock && unchanged(loop)) {
      const scope = loop;
      const use = reusable(symbol, decl.name, scope, checker, summaries, literal.keys, node);
      if (use.ok && use.hasCall) {
        // A later round reads the names an earlier round wrote.
        let scratchName = `__hylo_h${counter++}`;
        while (usedNames.has(scratchName)) scratchName = `__hylo_h${counter++}`;
        usedNames.add(scratchName);
        candidates.push({
          loop,
          constStatement: node,
          declName: decl.name,
          symbol,
          keys: literal.keys,
          keyToInit: literal.inits,
          scratchName,
          profitability: objectAllocationProfitability(allocation),
        });
      }
    }
  }
  return candidates;
}

export const hoistReusePass: Pass = {
  name: "hoist-reuse",
  transformer: (artifact: Artifact) => (context) => (sourceFile) => {
    const checker = artifact.oracle.checker;
    // Summaries describe the callees as parsed. An earlier pass keeps their meaning.
    const summaries = computeSummaries(artifact.sourceFile, checker);
    const candidateIndex = buildCandidateIndex(sourceFile, checker);
    const usedNames = new Set<string>();
    const collectNames = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) usedNames.add(node.text);
      node.forEachChild(collectNames);
    };
    collectNames(artifact.sourceFile);
    const candidates = findCandidates(
      candidateIndex.objectAllocations,
      checker,
      summaries,
      artifact.noTransformNodes,
      unchangedSince(artifact.sourceFile, sourceFile),
      usedNames,
    );
    if (candidates.length === 0) return sourceFile;

    const byLoop = new Map<ts.IterationStatement, HoistCandidate[]>();
    const byStatement = new Map<ts.VariableStatement, HoistCandidate>();
    const bySymbol = new Map<ts.Symbol, HoistCandidate>();
    for (const candidate of candidates) {
      byLoop.set(candidate.loop, [...(byLoop.get(candidate.loop) ?? []), candidate]);
      byStatement.set(candidate.constStatement, candidate);
      bySymbol.set(candidate.symbol, candidate);
      recordDecision(artifact, {
        site: siteOf(candidate.constStatement),
        optimization: "hoist-reuse",
        status: "applied",
        reason: "hoisted a per-iteration allocation to a reused scratch outside the loop",
        evidence: { keys: candidate.keys, tier: 3, profitability: candidate.profitability },
        proof: new ProofBuilder()
          .pass("enumerate", "ranked object allocation candidate in a loop")
          .pass(
            "profitability",
            `score ${candidate.profitability.score}: ${candidate.profitability.reasons.join(", ")}`,
          )
          .pass("non-retaining-uses", "fields plus calls proven not to retain it")
          .applied(),
      });
    }

    const { factory } = context;
    const visit: ts.Visitor = (node) => {
      if (isNoTransformRoot(node, artifact.noTransformNodes)) return node;
      // A candidate loop: emit the hoisted scratch declaration, then the loop.
      const loopCandidates = byLoop.get(node as ts.IterationStatement);
      if (loopCandidates) {
        const hoisted = loopCandidates.map((loopCandidate) =>
          factory.createVariableStatement(
            undefined,
            factory.createVariableDeclarationList(
              [
                factory.createVariableDeclaration(
                  factory.createIdentifier(loopCandidate.scratchName),
                  undefined,
                  undefined,
                  factory.createObjectLiteralExpression(
                    loopCandidate.keys.map((key) =>
                      factory.createPropertyAssignment(
                        factory.createIdentifier(key),
                        factory.createNumericLiteral(0),
                      ),
                    ),
                    false,
                  ),
                ),
              ],
              ts.NodeFlags.Const,
            ),
          ),
        );
        const rewrittenLoop = ts.visitEachChild(node, visit, context);
        return [...hoisted, rewrittenLoop];
      }

      // The candidate const: replace with field-assignment statements.
      if (ts.isVariableStatement(node)) {
        const candidate = byStatement.get(node);
        if (candidate) {
          return candidate.keys.map((key) =>
            factory.createExpressionStatement(
              factory.createBinaryExpression(
                factory.createPropertyAccessExpression(
                  factory.createIdentifier(candidate.scratchName),
                  factory.createIdentifier(key),
                ),
                factory.createToken(ts.SyntaxKind.EqualsToken),
                ts.visitNode(candidate.keyToInit.get(key)!, visit, ts.isExpression)!,
              ),
            ),
          );
        }
      }

      // A reference to a hoisted local: rewrite to the scratch name.
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        const candidate = symbol ? bySymbol.get(symbol) : undefined;
        if (candidate && node !== candidate.declName) {
          return factory.createIdentifier(candidate.scratchName);
        }
      }

      return ts.visitEachChild(node, visit, context);
    };

    return ts.visitEachChild(sourceFile, visit, context);
  },
};
