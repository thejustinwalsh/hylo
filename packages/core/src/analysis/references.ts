import * as ts from "typescript";

/**
 * Every identifier in `container` that resolves to `symbol`, the declaration name
 * included. Resolution goes through the checker, so shadowing and re-binding are
 * handled correctly: two different `d`s in two scopes are two symbols.
 */
export function findReferences(
  symbol: ts.Symbol,
  container: ts.Node,
  checker: ts.TypeChecker,
): ts.Identifier[] {
  const refs: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const resolved = valueSymbol(node, checker);
      if (resolved === symbol) refs.push(node);
    }
    node.forEachChild(visit);
  };
  visit(container);
  return refs;
}

/** True when `ref` is the object of a member access (`ref.x` or `ref[i]`). */
export function isMemberAccessObject(ref: ts.Node): boolean {
  const parent = ref.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === ref) {
    return true;
  }
  if (ts.isElementAccessExpression(parent) && parent.expression === ref) {
    return true;
  }
  return false;
}

/** The nearest enclosing function-like node, or the source file at module top. */
export function enclosingScope(node: ts.Node): ts.Node {
  let current = node.parent;
  while (current) {
    if (ts.isFunctionLike(current) || ts.isSourceFile(current)) return current;
    current = current.parent;
  }
  return node.getSourceFile();
}

/** In `{x}` the checker resolves x as a property. The initializer reads the local binding. */
export function valueSymbol(node: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | undefined {
  const parent = node.parent;
  return parent && ts.isShorthandPropertyAssignment(parent) && parent.name === node
    ? checker.getShorthandAssignmentValueSymbol(parent)
    : checker.getSymbolAtLocation(node);
}

/**
 * Replacing an expression by a value loses its assignment target or call receiver.
 * Follow wrappers and nested assignment patterns before testing the consuming node.
 */
export function requiresReference(node: ts.Expression): boolean {
  let current: ts.Node = ts.getOriginalNode(node);
  while (current.parent) {
    const parent = current.parent;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isTypeAssertionExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isExpressionWithTypeArguments(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent)
    ) {
      current = parent;
      continue;
    }
    return (
      (ts.isBinaryExpression(parent) &&
        parent.left === current &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) &&
        parent.initializer === current) ||
      ((ts.isPostfixUnaryExpression(parent) || ts.isPrefixUnaryExpression(parent)) &&
        (parent.operator === ts.SyntaxKind.PlusPlusToken ||
          parent.operator === ts.SyntaxKind.MinusMinusToken)) ||
      ts.isDeleteExpression(parent) ||
      (ts.isPropertyAccessExpression(node) && ts.isTypeOfExpression(parent)) ||
      (ts.isCallExpression(parent) && parent.expression === current) ||
      (ts.isTaggedTemplateExpression(parent) && parent.tag === current)
    );
  }
  return true;
}

/** A direct eval can read or write local names that have no identifier use in the AST. */
export function isDirectEval(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || node.questionDotToken) return false;
  let callee: ts.Expression = node.expression;
  while (
    ts.isParenthesizedExpression(callee) ||
    ts.isAsExpression(callee) ||
    ts.isNonNullExpression(callee) ||
    ts.isTypeAssertionExpression(callee) ||
    ts.isSatisfiesExpression(callee)
  )
    callee = callee.expression;
  return ts.isIdentifier(callee) && callee.text === "eval";
}

/**
 * Can another module read this binding? A pass sees one file, so an exported
 * binding has uses it cannot rewrite. Covers `export const x`, `export { x as y }`
 * and `export default x`.
 */
export function isExportedBinding(
  declaration: ts.VariableDeclaration,
  checker: ts.TypeChecker,
): boolean {
  const module = checker.getSymbolAtLocation(declaration.getSourceFile());
  if (!module) return false;
  return checker.getExportsOfModule(module).some((symbol) => {
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return target.declarations?.includes(declaration) ?? false;
  });
}
