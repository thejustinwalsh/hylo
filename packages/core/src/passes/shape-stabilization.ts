import * as ts from "typescript";
import type { Artifact } from "../artifact.ts";
import type { Pass } from "../pass.ts";
import { recordDecision, siteOf } from "../artifact.ts";
import {
  enclosingScope,
  findReferences,
  isExportedBinding,
  isInNestedFunction,
  isMemberAccessObject,
  unchangedSince,
} from "../analysis/references.ts";
import { isProvablyPure } from "../analysis/purity.ts";
import { localEscapes } from "../analysis/escape.ts";
import { reflectiveObservations } from "../analysis/usage.ts";
import { computeSummaries, type FunctionSummary } from "../analysis/summaries.ts";
import { getAssertions } from "../analysis/assert.ts";
import { type Assumptions, isConstList } from "../analysis/evidence.ts";
import { ProofBuilder } from "../analysis/proof.ts";
import {
  analyzeFieldStateAfterAssignment,
  analyzeFieldStateAfterDeclaration,
  type FieldWrite,
} from "../analysis/field-state.ts";
import { isInsideNoTransform, isNoTransformRoot } from "../analysis/no-transform.ts";
import { buildCandidateIndex, type ObjectAllocationCandidate } from "../analysis/candidates.ts";
import {
  objectAllocationProfitability,
  rankByProfitability,
  type ProfitabilityScore,
} from "../analysis/profitability.ts";

// Shape-monomorphism analysis (spec 11.2). The most common cause of accidental
// polymorphism is objects reaching one logical shape by different paths: fields
// added after construction, in different orders, or conditionally so some instances
// carry a field and others do not. Each variation is a distinct hidden class, and a
// shared downstream access site goes polymorphic, then megamorphic.
//
// The fix is to give every instance one shape: initialize all fields up front, in
// one order, including the conditional ones (folded to `key: cond ? value :
// undefined`). We recognize a `const o = <literal>` followed by a bounded
// field-state run of its own field assignments and fold them into one literal:
//
//   const o = {}; o.x = a; if (c) o.z = d;   ->   const o = { x: a, z: c ? d : undefined };
//
// This changes only the reflective footprint (`'z' in o`, Object.keys, for-in,
// spread, serialization). It is therefore sound exactly when the object is never
// reflectively observed (9.1). The conditional fold preserves evaluation: the
// ternary evaluates `d` iff `c`, just as the `if` did, so no purity precondition is
// needed for the contiguous case. If the run crosses an interleaved statement,
// that barrier and the moved value must be proven pure. Values must not reference
// the object itself.
//
// Four-tier ladder (spec 10): non-escaping and unobserved -> apply (tier 1/2);
// escaping but `@hylo monomorphic` asserted -> apply (tier 3); escaping and not
// asserted, or visibly observed -> lint (tier 4).

interface ShapeCandidate {
  readonly anchorStatement: ts.Statement;
  readonly replacementKind: "declaration" | "assignment";
  readonly declaration: ts.VariableDeclaration;
  readonly symbol: ts.Symbol;
  readonly baseLiteral: ts.ObjectLiteralExpression;
  readonly folds: readonly FieldWrite[];
  readonly dropStatements: ts.Statement[];
  readonly fieldStateStop: string | undefined;
  readonly profitability: ProfitabilityScore;
}

function statementListFor(statement: ts.Statement): readonly ts.Statement[] | undefined {
  const parent = statement.parent;
  if (ts.isSourceFile(parent) || ts.isBlock(parent) || ts.isModuleBlock(parent)) {
    return parent.statements;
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

function variableDeclarationForSymbol(symbol: ts.Symbol): ts.VariableDeclaration | undefined {
  for (const declaration of symbol.declarations ?? []) {
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) {
      return declaration;
    }
  }
  return undefined;
}

function assignmentStartFor(
  allocation: ObjectAllocationCandidate,
  checker: ts.TypeChecker,
): { statement: ts.ExpressionStatement; initializer: ts.Expression } | undefined {
  let current: ts.Expression = allocation.node;
  while (
    current.parent &&
    (ts.isAsExpression(current.parent) ||
      ts.isTypeAssertionExpression(current.parent) ||
      ts.isSatisfiesExpression(current.parent) ||
      ts.isParenthesizedExpression(current.parent) ||
      ts.isNonNullExpression(current.parent))
  ) {
    current = current.parent;
  }
  const assignment = current.parent;
  if (
    !assignment ||
    !ts.isBinaryExpression(assignment) ||
    assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    assignment.right !== current ||
    !ts.isIdentifier(assignment.left)
  ) {
    return undefined;
  }
  if (allocation.symbol && checker.getSymbolAtLocation(assignment.left) !== allocation.symbol) {
    return undefined;
  }
  const statement = assignment.parent;
  if (!ts.isExpressionStatement(statement)) return undefined;
  return { statement, initializer: current };
}

function isIdentifierPropertyName(key: string): boolean {
  return /^[$A-Z_a-z][$\w]*$/.test(key);
}

function propertyNameFor(factory: ts.NodeFactory, key: string, origName: ts.Node): ts.PropertyName {
  const name = isIdentifierPropertyName(key)
    ? factory.createIdentifier(key)
    : factory.createStringLiteral(key);
  ts.setSourceMapRange(name, origName);
  return name;
}

function collectCandidatesFromIndex(
  allocations: readonly ObjectAllocationCandidate[],
  checker: ts.TypeChecker,
  factory: ts.NodeFactory,
  noTransformNodes: ReadonlySet<ts.Node>,
): ShapeCandidate[] {
  const candidates: ShapeCandidate[] = [];

  for (const allocation of rankByProfitability(allocations, objectAllocationProfitability)) {
    const decl = allocation.declaration;
    const symbol = allocation.symbol;
    if (!symbol) continue;

    const constStatement = constStatementFor(allocation);
    if (constStatement && decl && ts.isIdentifier(decl.name) && decl.initializer) {
      if (isInsideNoTransform(constStatement, noTransformNodes)) continue;

      const statements = statementListFor(constStatement);
      if (!statements) continue;
      const statementIndex = statements.indexOf(constStatement);
      if (statementIndex < 0) continue;

      const fieldState = analyzeFieldStateAfterDeclaration({
        declaration: decl,
        symbol,
        statements,
        statementIndex,
        checker,
        factory,
        allowPureInterleaving: true,
      });
      if (fieldState && fieldState.writes.length > 0) {
        candidates.push({
          anchorStatement: constStatement,
          replacementKind: "declaration",
          declaration: decl,
          symbol,
          baseLiteral: fieldState.base.literal,
          folds: fieldState.writes,
          dropStatements: fieldState.writes.flatMap((write) => [
            ...write.precedingStatements,
            write.statement,
          ]),
          fieldStateStop: fieldState.blockingPredicate,
          profitability: objectAllocationProfitability(allocation),
        });
      }
      continue;
    }

    const assignmentStart = assignmentStartFor(allocation, checker);
    if (assignmentStart) {
      if (isInsideNoTransform(assignmentStart.statement, noTransformNodes)) continue;
      const assignedDecl = variableDeclarationForSymbol(symbol);
      if (!assignedDecl) continue;
      const statements = statementListFor(assignmentStart.statement);
      if (!statements) continue;
      const statementIndex = statements.indexOf(assignmentStart.statement);
      if (statementIndex < 0) continue;
      const fieldState = analyzeFieldStateAfterAssignment({
        assignmentStatement: assignmentStart.statement,
        initializer: assignmentStart.initializer,
        symbol,
        statements,
        statementIndex,
        checker,
        factory,
        allowPureInterleaving: true,
      });
      if (fieldState && fieldState.writes.length > 0) {
        candidates.push({
          anchorStatement: assignmentStart.statement,
          replacementKind: "assignment",
          declaration: assignedDecl,
          symbol,
          baseLiteral: fieldState.base.literal,
          folds: fieldState.writes,
          dropStatements: fieldState.writes.flatMap((write) => [
            ...write.precedingStatements,
            write.statement,
          ]),
          fieldStateStop: fieldState.blockingPredicate,
          profitability: objectAllocationProfitability(allocation),
        });
      }
    }
  }
  return candidates;
}

type Verdict =
  | { readonly kind: "apply"; readonly tier: 1 | 3 }
  | { readonly kind: "lint"; readonly reason: string; readonly tier: 4 };

function reflectiveBlocker(
  candidate: ShapeCandidate,
  scope: ts.Node,
  checker: ts.TypeChecker,
  summaries: ReadonlyMap<ts.Symbol, FunctionSummary>,
): string | undefined {
  const observations = reflectiveObservations(candidate.declaration, scope, checker, summaries);
  if (observations.length === 0) return undefined;

  const hasConditionalFold = candidate.folds.some(
    (fold) => fold.state === "conditionally-assigned",
  );
  if (hasConditionalFold) {
    return "reflectively observed; conditional shape stabilization would change enumeration";
  }

  const lastFoldEnd = Math.max(...candidate.dropStatements.map((stmt) => stmt.end));
  const early = observations.find((observation) => observation.node.getStart() < lastFoldEnd);
  if (early) {
    return `${early.reason} before field-state lifetime closes`;
  }
  return undefined;
}

function escapesExceptAllowedReflection(
  candidate: ShapeCandidate,
  scope: ts.Node,
  checker: ts.TypeChecker,
  summaries: ReadonlyMap<ts.Symbol, FunctionSummary>,
): boolean {
  const allowedObservationNodes = new Set(
    reflectiveObservations(candidate.declaration, scope, checker, summaries).map(
      (observation) => observation.node,
    ),
  );

  for (const ref of findReferences(candidate.symbol, scope, checker)) {
    if (ref === candidate.declaration.name) continue;
    if (
      candidate.replacementKind === "assignment" &&
      ts.isBinaryExpression(ref.parent) &&
      ref.parent.left === ref &&
      ref.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ref.parent.parent === candidate.anchorStatement
    ) {
      continue;
    }
    if (isMemberAccessObject(ref)) continue;
    const parent = ref.parent;
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.includes(ref as ts.Expression)
    ) {
      const callee = ts.isIdentifier(parent.expression)
        ? checker.getSymbolAtLocation(parent.expression)
        : undefined;
      const resolved =
        callee && (callee.flags & ts.SymbolFlags.Alias) !== 0
          ? checker.getAliasedSymbol(callee)
          : callee;
      const summary = resolved ? summaries.get(resolved) : undefined;
      const index = parent.arguments!.indexOf(ref as ts.Expression);
      if (
        summary &&
        index < summary.paramLeaks.length &&
        !summary.paramLeaks[index] &&
        index < summary.paramReflects.length &&
        !summary.paramReflects[index]
      ) {
        continue;
      }
    }

    let current: ts.Node | undefined = ref;
    let allowed = false;
    while (current && current !== scope) {
      if (allowedObservationNodes.has(current)) {
        allowed = true;
        break;
      }
      current = current.parent;
    }
    if (!allowed) return true;
  }
  return false;
}

function isReturnOnlyEscapeAfterFieldState(
  candidate: ShapeCandidate,
  scope: ts.Node,
  checker: ts.TypeChecker,
): boolean {
  if (candidate.folds.some((fold) => fold.state !== "initialized")) return false;
  const lastFoldEnd = Math.max(...candidate.dropStatements.map((stmt) => stmt.end));

  for (const ref of findReferences(candidate.symbol, scope, checker)) {
    if (ref === candidate.declaration.name) continue;
    if (
      candidate.replacementKind === "assignment" &&
      ts.isBinaryExpression(ref.parent) &&
      ref.parent.left === ref &&
      ref.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ref.parent.parent === candidate.anchorStatement
    ) {
      continue;
    }
    if (isMemberAccessObject(ref)) continue;
    let current: ts.Node = ref;
    while (
      current.parent &&
      (ts.isAsExpression(current.parent) ||
        ts.isTypeAssertionExpression(current.parent) ||
        ts.isSatisfiesExpression(current.parent) ||
        ts.isParenthesizedExpression(current.parent) ||
        ts.isNonNullExpression(current.parent))
    ) {
      current = current.parent;
    }
    if (!ts.isReturnStatement(current.parent) || current.getStart() < lastFoldEnd) return false;
  }
  return true;
}

/**
 * The fold computes every field before the object exists under its name. Code
 * that runs in between and can reach the name would have seen the object half
 * built, and now sees the previous value, or none at all.
 */
function earlyObserver(
  candidate: ShapeCandidate,
  scope: ts.Node,
  checker: ts.TypeChecker,
): string | undefined {
  const refs = findReferences(candidate.symbol, scope, checker);
  const captured = refs.some((ref) => isInNestedFunction(ref, scope));
  if (candidate.replacementKind === "assignment") {
    if (captured) return "a closure can read the object while its fields are computed";
    if (enclosingScope(candidate.anchorStatement) !== scope) {
      return "the object is assigned outside the function that declares it";
    }
    if (isExportedBinding(candidate.declaration, checker)) {
      return "another module can read the binding while its fields are computed";
    }
    for (let node = candidate.anchorStatement.parent; node !== scope; node = node.parent) {
      if (ts.isTryStatement(node)) return "a handler can read the object half built";
    }
  } else if (captured && candidate.folds.some((fold) => !isProvablyPure(fold.value, checker))) {
    return "a closure can read the object while its fields are computed";
  }
  // `o.hasOwnProperty("z")` and any method reading `this` can tell a field
  // that is absent from one that holds undefined.
  if (
    candidate.folds.some((fold) => fold.state === "conditionally-assigned") &&
    refs.some((ref) => {
      const member = ref.parent;
      return (
        isMemberAccessObject(ref) &&
        ts.isCallExpression(member.parent) &&
        member.parent.expression === member
      );
    })
  ) {
    return "a method call can observe which fields exist";
  }
  return undefined;
}

function classify(
  candidate: ShapeCandidate,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  summaries: ReadonlyMap<ts.Symbol, FunctionSummary>,
  assumptions: Assumptions,
  unchanged: (node: ts.Node) => boolean,
): Verdict {
  // `o.x = v` asks the prototype chain first: a setter there runs, and a
  // read-only property there refuses the write. A property in the literal
  // does neither. No code in this file shows what Object.prototype holds.
  if (!assumptions.builtinPrototypes) {
    return {
      kind: "lint",
      reason: "a setter or read-only property on Object.prototype would see the assignment",
      tier: 4,
    };
  }
  // Assigning `__proto__` replaces the prototype the later assignments consult.
  if (candidate.folds.some((fold) => fold.key === "__proto__")) {
    return { kind: "lint", reason: "an assignment replaces the prototype", tier: 4 };
  }
  const scope = enclosingScope(candidate.declaration);
  // The statements to fold were read from the file as parsed. If an earlier
  // pass rewrote one, folding it would leave the rewritten copy behind too.
  if (!unchanged(scope)) {
    return {
      kind: "lint",
      reason: "an earlier pass rewrote the scope that builds the object",
      tier: 4,
    };
  }
  const early = earlyObserver(candidate, scope, checker);
  if (early) return { kind: "lint", reason: early, tier: 4 };
  const reflection = reflectiveBlocker(candidate, scope, checker, summaries);
  if (reflection) {
    return {
      kind: "lint",
      reason: reflection,
      tier: 4,
    };
  }
  if (
    candidate.replacementKind === "declaration" &&
    !localEscapes(candidate.declaration, scope, checker)
  ) {
    return { kind: "apply", tier: 1 };
  }
  if (isReturnOnlyEscapeAfterFieldState(candidate, scope, checker)) {
    return { kind: "apply", tier: 1 };
  }
  if (!escapesExceptAllowedReflection(candidate, scope, checker, summaries)) {
    return { kind: "apply", tier: 1 };
  }
  const assertions = getAssertions(candidate.anchorStatement, sourceFile);
  if (assertions.has("monomorphic") || assertions.has("stable")) {
    return { kind: "apply", tier: 3 };
  }
  return {
    kind: "lint",
    reason:
      "escapes, so it cannot be proven free of enumeration; assert @hylo monomorphic if instances are never enumerated",
    tier: 4,
  };
}

/**
 * Build the pass. With no assumption it folds nothing: every fold replaces an
 * assignment, which consults Object.prototype, by a definition, which does not.
 */
export function createShapeStabilizationPass(assumptions: Assumptions = {}): Pass {
  return {
    name: "shape-stabilization",
    transformer: (artifact: Artifact) => (context) => (sourceFile) => {
      const checker = artifact.oracle.checker;
      const { factory } = context;
      const summaries = computeSummaries(sourceFile, checker, artifact.oracle.program);
      const candidateIndex = buildCandidateIndex(sourceFile, checker);
      const candidates = collectCandidatesFromIndex(
        candidateIndex.objectAllocations,
        checker,
        factory,
        artifact.noTransformNodes,
      );
      if (candidates.length === 0) return sourceFile;

      const unchanged = unchangedSince(artifact.sourceFile, sourceFile);
      const dropSet = new Set<ts.Statement>();
      const replaceMap = new Map<ts.Statement, ShapeCandidate>();
      let applied = 0;

      for (const candidate of candidates) {
        const verdict = classify(candidate, sourceFile, checker, summaries, assumptions, unchanged);
        if (verdict.kind === "apply") {
          applied++;
          replaceMap.set(candidate.anchorStatement, candidate);
          for (const stmt of candidate.dropStatements) dropSet.add(stmt);
          recordDecision(artifact, {
            site: siteOf(candidate.anchorStatement),
            optimization: "shape-stabilization",
            status: "applied",
            reason: "folded incremental construction into one up-front shape",
            evidence: {
              keys: candidate.folds.map((f) => f.key),
              tier: verdict.tier,
              fieldStates: candidate.folds.map((f) => f.state),
              stoppedAt: candidate.fieldStateStop,
              profitability: candidate.profitability,
            },
            proof: new ProofBuilder()
              .pass("enumerate", "ranked object allocation candidate")
              .pass(
                "profitability",
                `score ${candidate.profitability.score}: ${candidate.profitability.reasons.join(", ")}`,
              )
              .pass(
                "field-state",
                candidate.fieldStateStop
                  ? `bounded field-state closed before kill point: ${candidate.fieldStateStop}`
                  : "bounded field-state covered the construction run",
              )
              .pass(
                "reflection-safe",
                verdict.tier === 3
                  ? "developer asserted monomorphic"
                  : "not reflectively observed before the field-state lifetime closes",
              )
              .applied(),
          });
        } else {
          recordDecision(artifact, {
            site: siteOf(candidate.anchorStatement),
            optimization: "shape-stabilization",
            status: "skipped",
            reason: verdict.reason,
            evidence: {
              tier: verdict.tier,
              stoppedAt: candidate.fieldStateStop,
              profitability: candidate.profitability,
            },
            proof: new ProofBuilder()
              .pass("enumerate", "ranked object allocation candidate")
              .pass(
                "profitability",
                `score ${candidate.profitability.score}: ${candidate.profitability.reasons.join(", ")}`,
              )
              .pass(
                "field-state",
                candidate.fieldStateStop
                  ? `bounded field-state closed before kill point: ${candidate.fieldStateStop}`
                  : "bounded field-state covered the construction run",
              )
              .fail("stabilizable", verdict.reason)
              .blocked(verdict.reason),
          });
        }
      }

      if (applied === 0) return sourceFile;

      const visit: ts.Visitor = (node) => {
        if (isNoTransformRoot(node, artifact.noTransformNodes)) return node;
        if (ts.isStatement(node) && dropSet.has(node)) {
          return undefined; // remove a folded assignment
        }
        if (ts.isExpressionStatement(node)) {
          const candidate = replaceMap.get(node);
          if (candidate && candidate.replacementKind === "assignment") {
            const folded = candidate.folds.map((f) =>
              factory.createPropertyAssignment(
                propertyNameFor(factory, f.key, f.origName),
                ts.visitNode(f.value, visit, ts.isExpression)!,
              ),
            );
            const literal = factory.createObjectLiteralExpression(
              [...candidate.baseLiteral.properties, ...folded],
              true,
            );
            const assignment = node.expression;
            if (
              ts.isBinaryExpression(assignment) &&
              assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken
            ) {
              return factory.createExpressionStatement(
                factory.createAssignment(assignment.left, literal),
              );
            }
          }
        }
        if (ts.isVariableStatement(node)) {
          const candidate = replaceMap.get(node);
          if (candidate && candidate.replacementKind === "declaration") {
            const folded = candidate.folds.map((f) => {
              return factory.createPropertyAssignment(
                propertyNameFor(factory, f.key, f.origName),
                ts.visitNode(f.value, visit, ts.isExpression)!,
              );
            });
            const literal = factory.createObjectLiteralExpression(
              [...candidate.baseLiteral.properties, ...folded],
              true,
            );
            const decl = candidate.declaration;
            const original = decl.initializer!;
            const newInit = ts.isAsExpression(original)
              ? factory.createAsExpression(literal, original.type)
              : ts.isSatisfiesExpression(original)
                ? factory.createSatisfiesExpression(literal, original.type)
                : literal;
            return factory.createVariableStatement(
              node.modifiers,
              factory.createVariableDeclarationList(
                [
                  factory.createVariableDeclaration(
                    decl.name,
                    decl.exclamationToken,
                    decl.type,
                    newInit,
                  ),
                ],
                node.declarationList.flags,
              ),
            );
          }
        }
        return ts.visitEachChild(node, visit, context);
      };

      return ts.visitEachChild(sourceFile, visit, context);
    },
  };
}

export const shapeStabilizationPass: Pass = createShapeStabilizationPass();
