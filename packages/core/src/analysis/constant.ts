import * as ts from "typescript";
import { isConstList, isInitializedRead } from "./evidence.ts";

/** The TS factory encodes a leading minus as an operator, even for negative zero. */
export function numberExpression(factory: ts.NodeFactory, value: number): ts.Expression {
  const magnitude = factory.createNumericLiteral(Math.abs(value));
  // Parenthesize for substitution on the left of exponentiation, e.g. (-2) ** 2.
  return value < 0 || Object.is(value, -0)
    ? factory.createParenthesizedExpression(
        factory.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, magnitude),
      )
    : magnitude;
}

function numericLiteralValue(expr: ts.Expression): number | undefined {
  if (!ts.isNumericLiteral(expr)) return undefined;
  const value = Number(expr.text);
  return Number.isInteger(value) ? value : undefined;
}

function integerResult(value: number): number | undefined {
  return Number.isFinite(value) && Number.isInteger(value) ? value : undefined;
}

function constInitializerFor(symbol: ts.Symbol): ts.Expression | undefined {
  const decl = symbol.valueDeclaration;
  if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer) return undefined;
  if (!ts.isIdentifier(decl.name)) return undefined;
  const list = decl.parent;
  if (!isConstList(list)) return undefined;
  return decl.initializer;
}

/**
 * Prove a bounded local integer constant. This deliberately handles only numeric
 * literals, const identifiers, and pure arithmetic over those values. No imports,
 * property reads, calls, enums, or runtime coercions.
 */
export function integerConstantValue(
  expr: ts.Expression,
  checker: ts.TypeChecker,
  seen: Set<ts.Symbol> = new Set(),
): number | undefined {
  const direct = numericLiteralValue(expr);
  if (direct !== undefined) return direct;

  if (ts.isParenthesizedExpression(expr)) {
    return integerConstantValue(expr.expression, checker, seen);
  }
  if (
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isSatisfiesExpression(expr)
  ) {
    return integerConstantValue(expr.expression, checker, seen);
  }
  if (ts.isPrefixUnaryExpression(expr)) {
    const value = integerConstantValue(expr.operand, checker, seen);
    if (value === undefined) return undefined;
    if (expr.operator === ts.SyntaxKind.PlusToken) return value;
    if (expr.operator === ts.SyntaxKind.MinusToken) return -value;
    return undefined;
  }
  if (ts.isIdentifier(expr)) {
    const symbol = checker.getSymbolAtLocation(expr);
    if (!symbol || seen.has(symbol)) return undefined;
    // Reading the constant before its declaration has run throws.
    if (!isInitializedRead(expr, checker)) return undefined;
    const init = constInitializerFor(symbol);
    if (!init) return undefined;
    seen.add(symbol);
    const value = integerConstantValue(init, checker, seen);
    seen.delete(symbol);
    return value;
  }
  if (ts.isBinaryExpression(expr)) {
    const left = integerConstantValue(expr.left, checker, seen);
    const right = integerConstantValue(expr.right, checker, seen);
    if (left === undefined || right === undefined) return undefined;
    switch (expr.operatorToken.kind) {
      case ts.SyntaxKind.PlusToken:
        return integerResult(left + right);
      case ts.SyntaxKind.MinusToken:
        return integerResult(left - right);
      case ts.SyntaxKind.AsteriskToken:
        return integerResult(left * right);
      case ts.SyntaxKind.SlashToken:
        return right === 0 ? undefined : integerResult(left / right);
      case ts.SyntaxKind.PercentToken:
        return right === 0 ? undefined : integerResult(left % right);
      default:
        return undefined;
    }
  }

  return undefined;
}
