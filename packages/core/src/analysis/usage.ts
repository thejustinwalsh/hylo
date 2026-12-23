import * as ts from "typescript";
import { findReferences } from "./references.ts";
import type { FunctionSummary } from "./summaries.ts";

// Reflective observation: ways a local's shape or contents are inspected at runtime
// rather than read field by field. Most of these (spread, for-in, the `in`
// operator, a reflective builtin call) also make the value escape, so the escape
// analysis already rejects them; we re-check the clear ones for an explicit,
// readable signal. The one case escape does NOT catch is `delete local.x`, which
// keeps the local non-escaping yet mutates and exposes its shape.

const REFLECTIVE_GLOBALS = new Set(["Object", "Reflect", "JSON"]);

function isReflectiveCallee(expr: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(expr)) return false;
  const base = expr.expression;
  return ts.isIdentifier(base) && REFLECTIVE_GLOBALS.has(base.text);
}

/** Is the object bound to `decl` reflectively observed anywhere in `container`? */
export function isReflectivelyObserved(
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
    const parent = ref.parent;

    // `delete local.x` / `delete local[i]`
    if (
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === ref &&
      ts.isDeleteExpression(parent.parent)
    ) {
      return true;
    }
    // `for (k in local)`
    if (ts.isForInStatement(parent) && parent.expression === ref) return true;
    // `{ ...local }` / `[ ...local ]`
    if (
      (ts.isSpreadAssignment(parent) || ts.isSpreadElement(parent)) &&
      parent.expression === ref
    ) {
      return true;
    }
    // `'x' in local`
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      parent.right === ref
    ) {
      return true;
    }
    // `Object.keys(local)`, `JSON.stringify(local)`, `Reflect.ownKeys(local)`, ...
    if (
      ts.isCallExpression(parent) &&
      parent.arguments.includes(ref as ts.Expression) &&
      isReflectiveCallee(parent.expression)
    ) {
      return true;
    }
  }
  return false;
}

export interface ReflectiveObservation {
  readonly node: ts.Node;
  readonly reason: string;
}

/** Reflective observations of the object bound to `decl`, with source nodes. */
export function reflectiveObservations(
  decl: ts.VariableDeclaration,
  container: ts.Node,
  checker: ts.TypeChecker,
  summaries?: ReadonlyMap<ts.Symbol, FunctionSummary>,
): readonly ReflectiveObservation[] {
  const name = decl.name;
  if (!ts.isIdentifier(name)) return [{ node: decl, reason: "non-identifier declaration" }];
  const symbol = checker.getSymbolAtLocation(name);
  if (!symbol) return [{ node: decl, reason: "unresolved declaration symbol" }];

  const observations: ReflectiveObservation[] = [];
  for (const ref of findReferences(symbol, container, checker)) {
    if (ref === name) continue;
    const parent = ref.parent;

    if (
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === ref &&
      ts.isDeleteExpression(parent.parent)
    ) {
      observations.push({ node: parent.parent, reason: "shape mutated by delete" });
      continue;
    }
    if (ts.isForInStatement(parent) && parent.expression === ref) {
      observations.push({ node: parent, reason: "reflectively observed by for-in" });
      continue;
    }
    if (
      (ts.isSpreadAssignment(parent) || ts.isSpreadElement(parent)) &&
      parent.expression === ref
    ) {
      observations.push({ node: parent, reason: "reflectively observed by spread" });
      continue;
    }
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      parent.right === ref
    ) {
      observations.push({ node: parent, reason: "reflectively observed by the in operator" });
      continue;
    }
    if (
      ts.isCallExpression(parent) &&
      parent.arguments.includes(ref as ts.Expression) &&
      isReflectiveCallee(parent.expression)
    ) {
      observations.push({ node: parent, reason: "reflectively observed by a builtin" });
      continue;
    }
    if (
      summaries &&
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
      if (summary && index < summary.paramReflects.length && summary.paramReflects[index]) {
        observations.push({
          node: parent,
          reason: summary.reflectReasons[index] ?? "passed to a reflective sink",
        });
      }
    }
  }
  return observations;
}
