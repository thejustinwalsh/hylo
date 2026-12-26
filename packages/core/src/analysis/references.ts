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

/** Parentheses and erased type syntax preserve a property's reference. */
export function outerReferenceExpression(node: ts.Expression): ts.Expression {
  let current = node;
  let parent = current.parent;
  while (
    parent &&
    (ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isTypeAssertionExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isExpressionWithTypeArguments(parent)) &&
    parent.expression === current
  ) {
    current = parent;
    parent = current.parent;
  }
  return current;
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

/**
 * Passes run one after another over one tree, but the checker and every parent
 * pointer still describe the file as it was parsed. A pass may therefore only
 * trust what it reads about a node that an earlier pass left alone. This
 * returns the test for that: the node, and so everything below it, is still
 * in the tree the pass was handed.
 */
export function unchangedSince(
  parsed: ts.SourceFile,
  current: ts.SourceFile,
): (node: ts.Node) => boolean {
  if (current === parsed) return () => true;
  let live: Set<ts.Node> | undefined;
  return (node) => {
    if (!live) {
      const nodes = new Set<ts.Node>();
      const visit = (child: ts.Node): void => {
        nodes.add(child);
        child.forEachChild(visit);
      };
      visit(current);
      live = nodes;
    }
    return live.has(node);
  };
}

/** Is `node` inside a function nested below `scope`? Such code can run at any later time. */
export function isInNestedFunction(node: ts.Node, scope: ts.Node): boolean {
  let current = node.parent;
  while (current && current !== scope) {
    if (ts.isFunctionLike(current) || ts.isClassStaticBlockDeclaration(current)) return true;
    current = current.parent;
  }
  return false;
}

/** Is `node` written to: assigned, incremented, or bound by a destructuring or loop target? */
export function isAssignmentTarget(node: ts.Expression): boolean {
  let current: ts.Node = node;
  while (current.parent) {
    const parent = current.parent;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isTypeAssertionExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === current) ||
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
          parent.operator === ts.SyntaxKind.MinusMinusToken))
    );
  }
  return false;
}

const writtenByFile = new WeakMap<ts.SourceFile, Set<ts.Symbol>>();

/** Every binding of `sourceFile` that is assigned somewhere after its declaration. */
export function writtenSymbols(sourceFile: ts.SourceFile, checker: ts.TypeChecker): Set<ts.Symbol> {
  const cached = writtenByFile.get(sourceFile);
  if (cached) return cached;
  const written = new Set<ts.Symbol>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isAssignmentTarget(node)) {
      const symbol = valueSymbol(node, checker);
      if (symbol) written.add(symbol);
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  writtenByFile.set(sourceFile, written);
  return written;
}

/**
 * A function or class expression takes its `name` from where it is written: a
 * property definition names it after the key, a variable after the binding,
 * an assignment to a property or an array element not at all. Moving one
 * between those places changes that name.
 */
export function isAnonymousFunctionDefinition(node: ts.Expression): boolean {
  let value = node;
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isNonNullExpression(value) ||
    ts.isTypeAssertionExpression(value) ||
    ts.isSatisfiesExpression(value)
  )
    value = value.expression;
  if (ts.isArrowFunction(value)) return true;
  return (ts.isFunctionExpression(value) || ts.isClassExpression(value)) && !value.name;
}

/** Property names every plain object answers through `Object.prototype`. */
export const OBJECT_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  "__proto__",
]);
