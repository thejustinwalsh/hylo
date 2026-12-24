import * as ts from "typescript";
import type { Artifact } from "../artifact.ts";
import type { Pass } from "../pass.ts";
import { recordDecision, siteOf } from "../artifact.ts";
import { ProofBuilder } from "../analysis/proof.ts";
import { buildCandidateIndex } from "../analysis/candidates.ts";
import { isInsideNoTransform, isNoTransformRoot } from "../analysis/no-transform.ts";
import { loopProfitability, rankByProfitability } from "../analysis/profitability.ts";
import { integerConstantValue } from "../analysis/constant.ts";
import { type Assumptions, isConstList, isLetList } from "../analysis/evidence.ts";
import {
  enclosingScope,
  findReferences,
  isAssignmentTarget,
  isInNestedFunction,
  requiresReference,
  unchangedSince,
} from "../analysis/references.ts";

interface BoundCachePlan {
  readonly loop: ts.ForStatement;
  readonly condition: ts.BinaryExpression;
  readonly initializer: ts.VariableDeclarationList;
  readonly bound: ts.PropertyAccessExpression;
  readonly temp: ts.Identifier;
}

function isLocalArrayLiteral(symbol: ts.Symbol | undefined): boolean {
  const declaration = symbol?.valueDeclaration;
  if (!declaration || !ts.isVariableDeclaration(declaration)) return false;
  if (!isConstList(declaration.parent)) return false;
  const initializer = declaration.initializer;
  return initializer !== undefined && ts.isArrayLiteralExpression(initializer);
}

function isSameSymbol(node: ts.Expression, symbol: ts.Symbol, checker: ts.TypeChecker): boolean {
  return ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol;
}

function writesThroughReceiver(
  node: ts.Node,
  receiverSymbol: ts.Symbol,
  checker: ts.TypeChecker,
): boolean {
  if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === receiverSymbol) {
    const parent = node.parent;
    if (
      ts.isBinaryExpression(parent) &&
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      return true;
    }
  }

  if (
    ts.isPropertyAccessExpression(node) &&
    isSameSymbol(node.expression, receiverSymbol, checker)
  ) {
    const parent = node.parent;
    return (
      (ts.isBinaryExpression(parent) &&
        parent.left === node &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      ((ts.isPostfixUnaryExpression(parent) || ts.isPrefixUnaryExpression(parent)) &&
        parent.operand === node) ||
      (ts.isDeleteExpression(parent) && parent.expression === node)
    );
  }

  if (
    ts.isElementAccessExpression(node) &&
    isSameSymbol(node.expression, receiverSymbol, checker)
  ) {
    const parent = node.parent;
    return (
      (ts.isBinaryExpression(parent) &&
        parent.left === node &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      ((ts.isPostfixUnaryExpression(parent) || ts.isPrefixUnaryExpression(parent)) &&
        parent.operand === node) ||
      (ts.isDeleteExpression(parent) && parent.expression === node)
    );
  }

  return false;
}

function callEscapesReceiver(
  node: ts.CallExpression,
  receiverSymbol: ts.Symbol,
  checker: ts.TypeChecker,
): "mutates" | "escapes" | undefined {
  if (
    ts.isPropertyAccessExpression(node.expression) &&
    isSameSymbol(node.expression.expression, receiverSymbol, checker)
  ) {
    return mutatingArrayMethodNames.has(node.expression.name.text) ? "mutates" : "escapes";
  }
  return node.arguments.some(
    (argument) =>
      ts.isIdentifier(argument) && checker.getSymbolAtLocation(argument) === receiverSymbol,
  )
    ? "escapes"
    : undefined;
}

const mutatingArrayMethodNames = new Set([
  "copyWithin",
  "fill",
  "pop",
  "push",
  "reverse",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

function receiverEscapesThroughUse(
  node: ts.Identifier,
  receiverSymbol: ts.Symbol,
  checker: ts.TypeChecker,
): boolean {
  if (checker.getSymbolAtLocation(node) !== receiverSymbol) return false;
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return false;
  if (ts.isElementAccessExpression(parent) && parent.expression === node) return false;
  if (ts.isVariableDeclaration(parent) && parent.initializer === node) return true;
  if (ts.isBinaryExpression(parent) && parent.right === node) return true;
  if (ts.isReturnStatement(parent)) return true;
  if (ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent)) return true;
  return false;
}

interface StatementListContext {
  readonly statements: readonly ts.Statement[];
  readonly index: number;
}

function collectLoopStatementContexts(
  sourceFile: ts.SourceFile,
): ReadonlyMap<ts.ForStatement, readonly StatementListContext[]> {
  const contexts = new Map<ts.ForStatement, readonly StatementListContext[]>();
  const visitStatementList = (
    statements: readonly ts.Statement[],
    path: readonly StatementListContext[],
  ): void => {
    for (let index = 0; index < statements.length; index++) {
      const statement = statements[index]!;
      const nextPath = [...path, { statements, index }];
      if (ts.isForStatement(statement)) contexts.set(statement, nextPath);
      visit(statement, nextPath);
    }
  };
  const visit = (node: ts.Node, path: readonly StatementListContext[]): void => {
    if (ts.isBlock(node) || ts.isSourceFile(node)) {
      visitStatementList(node.statements, path);
      return;
    }
    node.forEachChild((child) => visit(child, path));
  };
  visit(sourceFile, []);
  return contexts;
}

function receiverDeclarationIndex(
  statements: readonly ts.Statement[],
  receiverSymbol: ts.Symbol,
  checker: ts.TypeChecker,
): number {
  return statements.findIndex((statement) => {
    if (!ts.isVariableStatement(statement)) return false;
    return statement.declarationList.declarations.some(
      (declaration) =>
        ts.isIdentifier(declaration.name) &&
        checker.getSymbolAtLocation(declaration.name) === receiverSymbol &&
        declaration.initializer !== undefined &&
        ts.isArrayLiteralExpression(declaration.initializer),
    );
  });
}

function receiverPrivateBeforeLoop(
  contexts: readonly StatementListContext[] | undefined,
  receiverSymbol: ts.Symbol,
  checker: ts.TypeChecker,
): { ok: boolean; reason?: string } {
  if (!contexts || contexts.length === 0)
    return { ok: false, reason: "loop is not in a statement list" };
  let declarationContextIndex = -1;
  for (let i = contexts.length - 1; i >= 0; i--) {
    const context = contexts[i]!;
    const declarationIndex = receiverDeclarationIndex(context.statements, receiverSymbol, checker);
    if (declarationIndex >= 0 && declarationIndex < context.index) {
      declarationContextIndex = i;
      break;
    }
  }
  if (declarationContextIndex < 0) {
    return {
      ok: false,
      reason: "length receiver declaration does not dominate the loop statement path",
    };
  }

  let reason: string | undefined;
  const fail = (why: string): void => {
    reason ??= why;
  };
  const visit = (node: ts.Node): void => {
    if (reason) return;
    if (writesThroughReceiver(node, receiverSymbol, checker)) {
      fail("length receiver is mutated before the loop");
      return;
    }
    if (ts.isCallExpression(node)) {
      const callUse = callEscapesReceiver(node, receiverSymbol, checker);
      if (callUse === "mutates") {
        fail("length receiver is mutated before the loop");
        return;
      }
      if (callUse === "escapes") {
        fail("length receiver escapes through a call before the loop");
        return;
      }
    }
    if (ts.isIdentifier(node) && receiverEscapesThroughUse(node, receiverSymbol, checker)) {
      fail("length receiver is aliased or escapes before the loop");
      return;
    }
    node.forEachChild(visit);
  };

  for (let contextIndex = declarationContextIndex; contextIndex < contexts.length; contextIndex++) {
    const context = contexts[contextIndex]!;
    const start =
      contextIndex === declarationContextIndex
        ? receiverDeclarationIndex(context.statements, receiverSymbol, checker) + 1
        : 0;
    for (let i = start; i < context.index; i++) {
      context.statements[i]!.forEachChild(visit);
      if (reason) return { ok: false, reason };
    }
  }
  return { ok: true };
}

function bodyKeepsLengthStable(
  body: ts.Node,
  receiverSymbol: ts.Symbol,
  checker: ts.TypeChecker,
): { ok: boolean; reason?: string } {
  let safe = true;
  let reason: string | undefined;
  let functionDepth = 0;
  const fail = (why: string): void => {
    safe = false;
    reason = why;
  };
  const visit = (node: ts.Node): void => {
    if (!safe) return;
    if (ts.isFunctionLike(node)) functionDepth++;
    if (
      functionDepth > 0 &&
      ts.isIdentifier(node) &&
      checker.getSymbolAtLocation(node) === receiverSymbol
    ) {
      fail("loop body captures the length receiver");
      return;
    }
    if (writesThroughReceiver(node, receiverSymbol, checker)) {
      fail("loop body can mutate the length receiver");
      return;
    }
    if (ts.isCallExpression(node)) {
      const callUse = callEscapesReceiver(node, receiverSymbol, checker);
      if (callUse === "mutates") {
        fail("loop body can mutate the length receiver");
        return;
      }
      if (callUse === "escapes") {
        fail("loop body can escape the length receiver");
        return;
      }
    }
    if (ts.isIdentifier(node) && receiverEscapesThroughUse(node, receiverSymbol, checker)) {
      fail("loop body can alias or escape the length receiver");
      return;
    }
    node.forEachChild(visit);
    if (ts.isFunctionLike(node)) functionDepth--;
  };
  visit(body);
  return safe ? { ok: true } : { ok: false, reason: reason ?? "loop body is not stable" };
}

const appendingArrayMethodNames = new Set(["pop", "push", "shift", "unshift"]);

/**
 * The checks above name the uses that are known to change or leak the array.
 * This one names the uses that are known not to, and refuses the rest: a use
 * it does not recognise could hand the array to code that runs during the
 * loop. Reads are safe anywhere. A direct write or push is safe only in the
 * loop's own function and outside the loop, where it cannot run while the
 * loop does.
 */
function everyUseKeepsLength(
  loop: ts.ForStatement,
  receiverSymbol: ts.Symbol,
  checker: ts.TypeChecker,
): boolean {
  const declaration = receiverSymbol.valueDeclaration!;
  const scope = enclosingScope(declaration);
  const loopIsDirect = enclosingScope(loop) === scope;
  for (const ref of findReferences(receiverSymbol, scope, checker)) {
    const parent = ref.parent;
    if (ts.isVariableDeclaration(parent) && parent.name === ref) continue;
    const member =
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === ref
        ? parent
        : undefined;
    if (member && !requiresReference(member)) continue;
    if (
      (ts.isSpreadElement(parent) && parent.expression === ref) ||
      (ts.isForOfStatement(parent) && parent.expression === ref)
    ) {
      continue;
    }
    const insideLoop = ref.pos >= loop.pos && ref.end <= loop.end;
    if (!member || insideLoop || !loopIsDirect || isInNestedFunction(ref, scope)) return false;
    if (isAssignmentTarget(member)) continue;
    const call = member.parent;
    if (
      ts.isPropertyAccessExpression(member) &&
      appendingArrayMethodNames.has(member.name.text) &&
      ts.isCallExpression(call) &&
      call.expression === member &&
      ts.isExpressionStatement(call.parent)
    ) {
      continue;
    }
    return false;
  }
  return true;
}

/**
 * Does every use read an own property of the array? A method such as `push`
 * is found on Array.prototype, where it can be replaced by a function that
 * keeps the array. An element outside the array is looked up there too, and
 * can be a getter. Only `length` and an element the loop bound proves to
 * exist are the array's own. With only such uses the length never changes.
 */
function everyUseIsOwn(
  loop: ts.ForStatement,
  index: ts.Identifier,
  receiverSymbol: ts.Symbol,
  checker: ts.TypeChecker,
): boolean {
  const declaration = receiverSymbol.valueDeclaration as ts.VariableDeclaration;
  const literal = declaration.initializer as ts.ArrayLiteralExpression;
  if (literal.elements.some((e) => ts.isSpreadElement(e) || ts.isOmittedExpression(e))) {
    return false;
  }
  const indexSymbol = checker.getSymbolAtLocation(index);
  const { condition, incrementor } = loop;
  const start = (loop.initializer as ts.VariableDeclarationList).declarations[0]!.initializer;
  const from = start && ts.isNumericLiteral(start) ? Number(start.text) : -1;
  const unit =
    incrementor !== undefined &&
    (((ts.isPostfixUnaryExpression(incrementor) || ts.isPrefixUnaryExpression(incrementor)) &&
      incrementor.operator === ts.SyntaxKind.PlusPlusToken &&
      ts.isIdentifier(incrementor.operand) &&
      checker.getSymbolAtLocation(incrementor.operand) === indexSymbol) ||
      (ts.isBinaryExpression(incrementor) &&
        incrementor.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
        ts.isIdentifier(incrementor.left) &&
        checker.getSymbolAtLocation(incrementor.left) === indexSymbol &&
        integerConstantValue(incrementor.right, checker) === 1));
  // The index stays inside the array only from a whole start, under `<`, in single steps.
  const indexInRange =
    indexSymbol !== undefined &&
    Number.isSafeInteger(from) &&
    from >= 0 &&
    condition !== undefined &&
    ts.isBinaryExpression(condition) &&
    condition.operatorToken.kind === ts.SyntaxKind.LessThanToken &&
    unit &&
    !findReferences(indexSymbol, loop, checker).some(
      (ref) =>
        isAssignmentTarget(ref) &&
        !(incrementor && ref.pos >= incrementor.pos && ref.end <= incrementor.end),
    );
  const scope = enclosingScope(declaration);
  for (const ref of findReferences(receiverSymbol, scope, checker)) {
    const parent = ref.parent;
    if (ts.isVariableDeclaration(parent) && parent.name === ref) continue;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === ref &&
      parent.name.text === "length" &&
      !requiresReference(parent)
    ) {
      continue;
    }
    if (
      indexInRange &&
      ts.isElementAccessExpression(parent) &&
      parent.expression === ref &&
      !requiresReference(parent) &&
      ts.isIdentifier(parent.argumentExpression) &&
      checker.getSymbolAtLocation(parent.argumentExpression) === indexSymbol &&
      ref.pos >= loop.statement.pos &&
      ref.end <= loop.statement.end &&
      !isInNestedFunction(ref, enclosingScope(loop))
    ) {
      continue;
    }
    return false;
  }
  return true;
}

function planLoopBoundCache(
  loop: ts.ForStatement,
  contexts: readonly StatementListContext[] | undefined,
  checker: ts.TypeChecker,
  factory: ts.NodeFactory,
  unchanged: (node: ts.Node) => boolean,
  assumptions: Assumptions,
): { plan?: BoundCachePlan; blocked?: string } {
  const initializer = loop.initializer;
  if (!initializer || !ts.isVariableDeclarationList(initializer)) return {};
  if (!isLetList(initializer)) return {};
  if (initializer.declarations.length !== 1) return {};
  const declaration = initializer.declarations[0]!;
  if (!ts.isIdentifier(declaration.name)) return {};

  const condition = loop.condition;
  if (!condition || !ts.isBinaryExpression(condition)) return {};
  const op = condition.operatorToken.kind;
  if (op !== ts.SyntaxKind.LessThanToken && op !== ts.SyntaxKind.LessThanEqualsToken) return {};
  if (!ts.isIdentifier(condition.left) || condition.left.text !== declaration.name.text) return {};
  if (!ts.isPropertyAccessExpression(condition.right) || condition.right.name.text !== "length") {
    return {};
  }
  if (!ts.isIdentifier(condition.right.expression)) return {};

  const receiverSymbol = checker.getSymbolAtLocation(condition.right.expression);
  if (!isLocalArrayLiteral(receiverSymbol)) {
    return { blocked: "length receiver is not a local const array literal" };
  }
  const privateBeforeLoop = receiverPrivateBeforeLoop(contexts, receiverSymbol!, checker);
  if (!privateBeforeLoop.ok) {
    return {
      blocked: privateBeforeLoop.reason ?? "length receiver is not private before the loop",
    };
  }
  const stableBody = bodyKeepsLengthStable(loop.statement, receiverSymbol!, checker);
  if (!stableBody.ok) {
    return {
      blocked: stableBody.reason ?? "loop body can mutate, capture, or escape the length receiver",
    };
  }
  // The step and the condition run once per iteration, like the body.
  for (const part of [loop.incrementor, condition.left]) {
    if (part && !bodyKeepsLengthStable(part, receiverSymbol!, checker).ok) {
      return { blocked: "loop step can mutate, capture, or escape the length receiver" };
    }
  }
  if (!everyUseKeepsLength(loop, receiverSymbol!, checker)) {
    return { blocked: "length receiver has a use that could change its length during the loop" };
  }
  if (
    !assumptions.builtinPrototypes &&
    !everyUseIsOwn(loop, declaration.name, receiverSymbol!, checker)
  ) {
    return {
      blocked: "length receiver has a use that Array.prototype answers, where it can be replaced",
    };
  }
  if (!unchanged(enclosingScope(receiverSymbol!.valueDeclaration!))) {
    return { blocked: "an earlier pass rewrote the scope of the length receiver" };
  }

  return {
    plan: {
      loop,
      condition,
      initializer,
      bound: condition.right,
      temp: factory.createUniqueName("_hyloLen"),
    },
  };
}

/**
 * Build the pass. With no assumption the array may only be read through its
 * own `length` and the elements the loop bound proves to exist.
 */
export function createLoopBoundCachePass(assumptions: Assumptions = {}): Pass {
  return {
    name: "loop-bound-cache",
    transformer: (artifact: Artifact) => (context) => (sourceFile) => {
      const checker = artifact.oracle.checker;
      const { factory } = context;
      const candidateIndex = buildCandidateIndex(sourceFile, checker);
      const statementContexts = collectLoopStatementContexts(sourceFile);
      const plans = new Map<ts.ForStatement, BoundCachePlan>();
      const unchanged = unchangedSince(artifact.sourceFile, sourceFile);

      for (const candidate of rankByProfitability(candidateIndex.loops, loopProfitability)) {
        const node = candidate.node;
        if (!ts.isForStatement(node)) continue;
        if (isInsideNoTransform(node, artifact.noTransformNodes)) continue;
        const profitability = loopProfitability(candidate);
        const { plan, blocked } = planLoopBoundCache(
          node,
          statementContexts.get(node),
          checker,
          factory,
          unchanged,
          assumptions,
        );
        if (plan) {
          plans.set(node, plan);
          recordDecision(artifact, {
            site: siteOf(node),
            optimization: "loop-bound-cache",
            status: "applied",
            reason: "cached a stable local array length bound before the loop",
            evidence: { bound: "local-array-length", profitability },
            proof: new ProofBuilder()
              .pass("enumerate", "for loop with a dynamic length bound")
              .pass(
                "profitability",
                `score ${profitability.score}: ${profitability.reasons.join(", ")}`,
              )
              .pass("local-array", "length receiver is a local const array literal")
              .pass("pre-loop-privacy", "receiver does not escape before the loop")
              .pass(
                "body-stability",
                "body does not mutate, capture, alias, or escape the receiver",
              )
              .applied(),
          });
        } else if (blocked !== undefined) {
          recordDecision(artifact, {
            site: siteOf(node),
            optimization: "loop-bound-cache",
            status: "skipped",
            reason: blocked,
            evidence: { tier: 4, profitability },
            proof: new ProofBuilder()
              .pass("enumerate", "for loop with a dynamic length bound")
              .pass(
                "profitability",
                `score ${profitability.score}: ${profitability.reasons.join(", ")}`,
              )
              .fail("stable-length-bound", blocked)
              .blocked(blocked),
          });
        }
      }

      if (plans.size === 0) return sourceFile;

      const visit: ts.Visitor = (node) => {
        if (isNoTransformRoot(node, artifact.noTransformNodes)) return node;
        if (ts.isForStatement(node)) {
          const plan = plans.get(node);
          if (plan) {
            const cachedDeclaration = factory.createVariableDeclaration(
              plan.temp,
              undefined,
              undefined,
              plan.bound,
            );
            const initializer = factory.updateVariableDeclarationList(plan.initializer, [
              ...plan.initializer.declarations,
              cachedDeclaration,
            ]);
            const condition = factory.updateBinaryExpression(
              plan.condition,
              plan.condition.left,
              plan.condition.operatorToken,
              plan.temp,
            );
            return factory.updateForStatement(
              node,
              initializer,
              condition,
              node.incrementor,
              ts.visitNode(node.statement, visit, ts.isStatement)!,
            );
          }
        }
        return ts.visitEachChild(node, visit, context);
      };

      return ts.visitEachChild(sourceFile, visit, context);
    },
  };
}

export const loopBoundCachePass: Pass = createLoopBoundCachePass();
