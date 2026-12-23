import * as ts from "typescript";
import { findReferences, isMemberAccessObject } from "./references.ts";

// Sound intra-procedural escape analysis. The value bound to a local does
// NOT escape iff every reference to it, other than its own declaration name, is
// the object of a member access (`local.x` or `local[i]`, read or written). Any
// other position is an escape: a return, a call or new argument, assignment to
// another binding or to a property, a spread, the `in`/for-in operand, yield,
// await, throw. This is sound by construction and intentionally incomplete until
// summaries or path facts make more positions transparent.

/**
 * Does the object bound to `decl` escape `container` (its enclosing function or
 * module)? True unless every use is a local member access. Destructuring binders
 * and unresolved symbols are proof-blocked as escapes.
 */
export function localEscapes(
  decl: ts.VariableDeclaration,
  container: ts.Node,
  checker: ts.TypeChecker,
): boolean {
  const name = decl.name;
  if (!ts.isIdentifier(name)) return true;
  const symbol = checker.getSymbolAtLocation(name);
  if (!symbol) return true;

  for (const ref of findReferences(symbol, container, checker)) {
    if (ref === name) continue;
    if (!isMemberAccessObject(ref)) return true;
  }
  return false;
}
