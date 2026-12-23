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
