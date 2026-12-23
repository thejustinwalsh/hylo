import * as ts from "typescript";

export interface LoopCandidate {
  readonly kind: "loop";
  readonly node: ts.IterationStatement;
  readonly loopDepth: number;
}

export interface CallCandidate {
  readonly kind: "call";
  readonly node: ts.CallExpression;
  readonly calleeSymbol?: ts.Symbol;
  readonly loopDepth: number;
}

export interface FunctionCandidate {
  readonly kind: "function";
  readonly node: ts.FunctionDeclaration;
  readonly symbol?: ts.Symbol;
}

export interface ObjectAllocationCandidate {
  readonly kind: "object-allocation";
  readonly node: ts.ObjectLiteralExpression;
  readonly declaration?: ts.VariableDeclaration;
  readonly symbol?: ts.Symbol;
  readonly loopDepth: number;
}

export interface FieldWriteCandidate {
  readonly kind: "field-write";
  readonly node: ts.BinaryExpression;
  readonly objectSymbol?: ts.Symbol;
  readonly key?: string;
  readonly loopDepth: number;
}

export interface CandidateIndex {
  readonly loops: readonly LoopCandidate[];
  readonly calls: readonly CallCandidate[];
  readonly functions: readonly FunctionCandidate[];
  readonly objectAllocations: readonly ObjectAllocationCandidate[];
  readonly fieldWrites: readonly FieldWriteCandidate[];
  readonly callEdges: ReadonlyMap<ts.CallExpression, ts.Symbol>;
}

function isLoop(node: ts.Node): node is ts.IterationStatement {
  return (
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node)
  );
}

function objectDeclaration(node: ts.ObjectLiteralExpression): ts.VariableDeclaration | undefined {
  const parent = node.parent;
  if (!parent) return undefined;
  if (ts.isVariableDeclaration(parent) && parent.initializer === node) return parent;
  if (
    (ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent)) &&
    ts.isVariableDeclaration(parent.parent) &&
    parent.parent.initializer === parent
  ) {
    return parent.parent;
  }
  return undefined;
}

function assignedObjectSymbol(
  node: ts.ObjectLiteralExpression,
  checker: ts.TypeChecker,
): ts.Symbol | undefined {
  let current: ts.Expression = node;
  while (
    current.parent &&
    (ts.isAsExpression(current.parent) ||
      ts.isSatisfiesExpression(current.parent) ||
      ts.isParenthesizedExpression(current.parent) ||
      ts.isNonNullExpression(current.parent))
  ) {
    current = current.parent;
  }
  const parent = current.parent;
  if (!parent) return undefined;
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === current &&
    ts.isIdentifier(parent.left)
  ) {
    return checker.getSymbolAtLocation(parent.left);
  }
  return undefined;
}

function fieldWrite(
  node: ts.BinaryExpression,
  checker: ts.TypeChecker,
): FieldWriteCandidate | undefined {
  if (
    node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(node.left)
  ) {
    return undefined;
  }
  const base = node.left.expression;
  const objectSymbol = ts.isIdentifier(base) ? checker.getSymbolAtLocation(base) : undefined;
  return {
    kind: "field-write",
    node,
    ...(objectSymbol && { objectSymbol }),
    key: node.left.name.text,
    loopDepth: 0,
  };
}

export function buildCandidateIndex(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
): CandidateIndex {
  const loops: LoopCandidate[] = [];
  const calls: CallCandidate[] = [];
  const functions: FunctionCandidate[] = [];
  const objectAllocations: ObjectAllocationCandidate[] = [];
  const fieldWrites: FieldWriteCandidate[] = [];
  const callEdges = new Map<ts.CallExpression, ts.Symbol>();

  const visit = (node: ts.Node, loopDepth: number): void => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      const symbol = checker.getSymbolAtLocation(node.name);
      functions.push({ kind: "function", node, ...(symbol && { symbol }) });
    }
    if (isLoop(node)) {
      loops.push({ kind: "loop", node, loopDepth });
      node.forEachChild((child) => visit(child, loopDepth + 1));
      return;
    }
    if (ts.isCallExpression(node)) {
      const calleeSymbol = ts.isIdentifier(node.expression)
        ? checker.getSymbolAtLocation(node.expression)
        : undefined;
      calls.push({ kind: "call", node, ...(calleeSymbol && { calleeSymbol }), loopDepth });
      if (calleeSymbol) callEdges.set(node, calleeSymbol);
    }
    if (ts.isObjectLiteralExpression(node)) {
      const declaration = objectDeclaration(node);
      const symbol =
        declaration && ts.isIdentifier(declaration.name)
          ? checker.getSymbolAtLocation(declaration.name)
          : assignedObjectSymbol(node, checker);
      objectAllocations.push({
        kind: "object-allocation",
        node,
        ...(declaration && { declaration }),
        ...(symbol && { symbol }),
        loopDepth,
      });
    }
    if (ts.isBinaryExpression(node)) {
      const write = fieldWrite(node, checker);
      if (write) fieldWrites.push({ ...write, loopDepth });
    }
    node.forEachChild((child) => visit(child, loopDepth));
  };

  visit(sourceFile, 0);
  return { loops, calls, functions, objectAllocations, fieldWrites, callEdges };
}
