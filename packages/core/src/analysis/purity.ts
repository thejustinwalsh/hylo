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
 * Evaluating it runs no user code and cannot throw. The proof comes from the
 * code, never from a declared type: see evidence.ts. Unknown forms are
 * proof-blocked as impure until a rule or summary covers them.
 */
export function isProvablyPure(
  node: ts.Expression,
  checker: ts.TypeChecker,
  given?: ReadonlySet<ts.Symbol>,
): boolean {
  // `given` names variables the caller has shown to hold a plain primitive,
  // such as a parameter whose argument was checked at the call.
  return isProvablyPureOnSeam(fromTypeScript(node), typeScriptPropertyFacts(checker, given));
}

/**
 * Is `node` free of every effect that is written in it? It contains no call,
 * assignment, `await`, `yield` or spread. What it can still do is implicit:
 * run a getter, convert an operand through `valueOf`, or throw. Such an
 * expression may be evaluated where it stands, once, with its operands in
 * order. It may not be moved past another effect, copied or dropped: ask
 * `isProvablyPure` for that.
 */
export function hasOnlyImplicitEffects(node: ts.Expression): boolean {
  return isProvablyPureOnSeam(fromTypeScript(node), {
    isDataPropertyAccess: () => true,
    isReadable: () => true,
    isPlainPrimitive: () => true,
  });
}

/**
 * Can `node` be written out more than once in place of one evaluation? It must
 * be pure, and it must not create a value with an identity: two copies of an
 * object, array, function, class or regular expression literal are two values.
 */
export function isDuplicable(
  node: ts.Expression,
  checker: ts.TypeChecker,
  given?: ReadonlySet<ts.Symbol>,
): boolean {
  if (!isProvablyPure(node, checker, given)) return false;
  const blocks = (current: ts.Node): boolean =>
    ts.isObjectLiteralExpression(current) ||
    ts.isArrayLiteralExpression(current) ||
    ts.isFunctionLike(current) ||
    ts.isClassLike(current) ||
    ts.isRegularExpressionLiteral(current) ||
    (ts.forEachChild(current, blocks) ?? false);
  return !blocks(node);
}
