// Provably-pure predicate, per spec section 9.2.
//
// The rule now lives on the AST seam, in src/ast/purity.ts, where it can be
// exercised against a hand-built AST with no parser. What remains here is the
// TypeScript boundary: convert, and supply the one fact syntax cannot answer.
//
// This file keeps its original signature so its four callers -- inline.ts,
// simplify.ts, field-state.ts and the analysis index -- do not move in the same
// commit as the rule. They cross the seam when they are migrated themselves.

import * as ts from "typescript";
import { fromTypeScript, typeScriptPropertyFacts } from "../ast/from-typescript.ts";
import { isProvablyPure as isProvablyPureOnSeam } from "../ast/purity.ts";

/**
 * Is `node` provably free of side effects and safe to move, reuse, or elide?
 * Unknown forms are proof-blocked as impure until a rule or summary covers them.
 */
export function isProvablyPure(node: ts.Expression, checker: ts.TypeChecker): boolean {
  return isProvablyPureOnSeam(fromTypeScript(node), typeScriptPropertyFacts(checker));
}

const COERCION_FREE =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined;

function isPrimitive(node: ts.Expression, checker: ts.TypeChecker): boolean {
  const type = checker.getTypeAtLocation(node);
  const parts = type.isUnion() ? type.types : [type];
  return parts.every((part) => (part.flags & COERCION_FREE) !== 0);
}

/** Does this operator convert an object operand by calling its `valueOf` or `toString`? */
function coercesObject(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (ts.isPrefixUnaryExpression(node)) {
    return node.operator !== ts.SyntaxKind.ExclamationToken && !isPrimitive(node.operand, checker);
  }
  if (ts.isTemplateExpression(node)) return true;
  if (!ts.isBinaryExpression(node)) return false;
  switch (node.operatorToken.kind) {
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
    case ts.SyntaxKind.AmpersandAmpersandToken:
    case ts.SyntaxKind.BarBarToken:
    case ts.SyntaxKind.QuestionQuestionToken:
    case ts.SyntaxKind.CommaToken:
      return false;
    default:
      return !isPrimitive(node.left, checker) || !isPrimitive(node.right, checker);
  }
}

/**
 * Can `node` be written out more than once in place of one evaluation? It must
 * be pure, and it must not create a value with an identity: two copies of an
 * object, array, function, class or regular expression literal are two values.
 * An operator on a value not known to be primitive may call its conversion
 * methods, and a second copy would call them again.
 */
export function isDuplicable(node: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!isProvablyPure(node, checker)) return false;
  const blocks = (current: ts.Node): boolean =>
    ts.isObjectLiteralExpression(current) ||
    ts.isArrayLiteralExpression(current) ||
    ts.isFunctionLike(current) ||
    ts.isClassLike(current) ||
    ts.isRegularExpressionLiteral(current) ||
    coercesObject(current, checker) ||
    (ts.forEachChild(current, blocks) ?? false);
  return !blocks(node);
}
