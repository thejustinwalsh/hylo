import * as ts from "typescript";
import type { Artifact } from "../artifact.ts";
import type { Pass } from "../pass.ts";
import { recordDecision, siteOf } from "../artifact.ts";
import { numberExpression } from "../analysis/constant.ts";
import {
  enclosingScope,
  findReferences,
  isDirectEval,
  requiresReference,
} from "../analysis/references.ts";
import { isInsideNoTransform, isNoTransformRoot } from "../analysis/no-transform.ts";
import { isProvablyPure } from "../analysis/purity.ts";
import { ProofBuilder } from "../analysis/proof.ts";

function numericLiteralValue(node: ts.Expression): number | undefined {
  if (ts.isParenthesizedExpression(node)) return numericLiteralValue(node.expression);
  return ts.isNumericLiteral(node) ? Number(node.text) : undefined;
}

// Discarding a computation also removes its implicit calls and exceptions. A
// declared number can still have a valueOf hook, and a data field can be a getter.
function canDiscard(expression: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!isProvablyPure(expression, checker)) return false;
  const mayDispatch = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false;
    if (ts.isPropertyAccessExpression(node)) return true;
    if (ts.isIdentifier(node) && !isInitializedBinding(node, checker)) return true;
    if (ts.isPrefixUnaryExpression(node) && node.operator !== ts.SyntaxKind.ExclamationToken) {
      return numericLiteralValue(node.operand) === undefined;
    }
    if (ts.isBinaryExpression(node)) {
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        case ts.SyntaxKind.AmpersandAmpersandToken:
        case ts.SyntaxKind.BarBarToken:
        case ts.SyntaxKind.QuestionQuestionToken:
          break;
        default:
          return (
            numericLiteralValue(node.left) === undefined ||
            numericLiteralValue(node.right) === undefined
          );
      }
    }
    return ts.forEachChild(node, mayDispatch) ?? false;
  };
  return !mayDispatch(expression);
}

/**
 * Reading a `let`, `const` or class binding before its declaration has run
 * throws. Only a binding that is declared earlier in a block around the read,
 * or that has no such dead zone, is known to be readable.
 */
function isInitializedBinding(node: ts.Identifier, checker: ts.TypeChecker): boolean {
  const parent = node.parent;
  if (parent && (ts.isPropertyAssignment(parent) || ts.isPropertyAccessExpression(parent))) {
    if (parent.name === node) return true;
  }
  const symbol =
    parent && ts.isShorthandPropertyAssignment(parent)
      ? checker.getShorthandAssignmentValueSymbol(parent)
      : checker.getSymbolAtLocation(node);
  if (!symbol) return false;
  if (symbol === checker.getSymbolAtLocation(node) && node.text === "undefined") {
    if (!symbol.valueDeclaration) return true;
  }
  const declaration = symbol.valueDeclaration;
  if (!declaration || declaration.getSourceFile() !== node.getSourceFile()) return false;
  if (ts.isParameter(declaration) || ts.isFunctionDeclaration(declaration)) return true;
  if (!ts.isVariableDeclaration(declaration)) return false;
  const list = declaration.parent;
  if (!ts.isVariableDeclarationList(list)) return false;
  if ((list.flags & ts.NodeFlags.BlockScoped) === 0) return true;
  const block = list.parent.parent;
  return (
    ts.isVariableStatement(list.parent) &&
    (ts.isBlock(block) || ts.isSourceFile(block)) &&
    declaration.end <= node.pos &&
    node.end <= block.end &&
    enclosingScope(declaration) === enclosingScope(node)
  );
}

function booleanLiteralValue(node: ts.Expression): boolean | undefined {
  if (ts.isParenthesizedExpression(node)) return booleanLiteralValue(node.expression);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  return undefined;
}

function createBooleanLiteral(factory: ts.NodeFactory, value: boolean): ts.Expression {
  return value ? factory.createTrue() : factory.createFalse();
}

function numericFold(operator: ts.SyntaxKind, left: number, right: number): number | undefined {
  switch (operator) {
    case ts.SyntaxKind.PlusToken:
      return left + right;
    case ts.SyntaxKind.MinusToken:
      return left - right;
    case ts.SyntaxKind.AsteriskToken:
      return left * right;
    case ts.SyntaxKind.LessThanToken:
    case ts.SyntaxKind.LessThanEqualsToken:
    case ts.SyntaxKind.GreaterThanToken:
    case ts.SyntaxKind.GreaterThanEqualsToken:
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return undefined;
    default:
      return undefined;
  }
}

function numericCompare(operator: ts.SyntaxKind, left: number, right: number): boolean | undefined {
  switch (operator) {
    case ts.SyntaxKind.LessThanToken:
      return left < right;
    case ts.SyntaxKind.LessThanEqualsToken:
      return left <= right;
    case ts.SyntaxKind.GreaterThanToken:
      return left > right;
    case ts.SyntaxKind.GreaterThanEqualsToken:
      return left >= right;
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
      return left === right;
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return left !== right;
    default:
      return undefined;
  }
}

function booleanFold(operator: ts.SyntaxKind, left: boolean, right: boolean): boolean | undefined {
  switch (operator) {
    case ts.SyntaxKind.AmpersandAmpersandToken:
      return left && right;
    case ts.SyntaxKind.BarBarToken:
      return left || right;
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
      return left === right;
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return left !== right;
    default:
      return undefined;
  }
}

function foldBinary(
  node: ts.BinaryExpression,
  factory: ts.NodeFactory,
): { readonly expression: ts.Expression; readonly evidence: unknown } | undefined {
  const operator = node.operatorToken.kind;
  const leftNumber = numericLiteralValue(node.left);
  const rightNumber = numericLiteralValue(node.right);
  if (leftNumber !== undefined && rightNumber !== undefined) {
    const arithmetic = numericFold(operator, leftNumber, rightNumber);
    if (arithmetic !== undefined && Number.isFinite(arithmetic) && !Object.is(arithmetic, -0)) {
      return {
        expression: numberExpression(factory, arithmetic),
        evidence: {
          kind: "numeric-arithmetic",
          operator: ts.tokenToString(operator),
          value: arithmetic,
        },
      };
    }
    const comparison = numericCompare(operator, leftNumber, rightNumber);
    if (comparison !== undefined) {
      return {
        expression: createBooleanLiteral(factory, comparison),
        evidence: {
          kind: "numeric-comparison",
          operator: ts.tokenToString(operator),
          value: comparison,
        },
      };
    }
  }

  const leftBoolean = booleanLiteralValue(node.left);
  const rightBoolean = booleanLiteralValue(node.right);
  if (leftBoolean !== undefined && rightBoolean !== undefined) {
    const folded = booleanFold(operator, leftBoolean, rightBoolean);
    if (folded !== undefined) {
      return {
        expression: createBooleanLiteral(factory, folded),
        evidence: { kind: "boolean", operator: ts.tokenToString(operator), value: folded },
      };
    }
  }

  return undefined;
}

function staticPropertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function objectLiteralPropertyRead(
  node: ts.PropertyAccessExpression,
  checker: ts.TypeChecker,
): { readonly expression: ts.Expression; readonly evidence: unknown } | undefined {
  const expression = ts.isParenthesizedExpression(node.expression)
    ? node.expression.expression
    : node.expression;
  if (!ts.isObjectLiteralExpression(expression) || requiresReference(node)) return undefined;

  const targetKey = node.name.text;
  let target: ts.Expression | undefined;
  let targetIndex = -1;
  const initializers: ts.Expression[] = [];
  for (let index = 0; index < expression.properties.length; index++) {
    const property = expression.properties[index]!;
    if (ts.isPropertyAssignment(property)) {
      const key = staticPropertyName(property.name);
      // A colon entry named __proto__ sets the prototype, not a data property.
      if (!key || key === "__proto__") return undefined;
      initializers.push(property.initializer);
      if (key === targetKey) {
        target = property.initializer;
        targetIndex = index;
      }
      continue;
    }
    if (ts.isShorthandPropertyAssignment(property)) {
      initializers.push(property.name);
      if (property.name.text === targetKey) {
        target = property.name;
        targetIndex = index;
      }
      continue;
    }
    return undefined;
  }

  if (!target) return undefined;
  // Property definitions give anonymous functions and classes an observable name.
  let value = target;
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isNonNullExpression(value) ||
    ts.isTypeAssertionExpression(value) ||
    ts.isSatisfiesExpression(value)
  )
    value = value.expression;
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value) || ts.isClassExpression(value)) {
    return undefined;
  }
  for (let index = 0; index < initializers.length; index++) {
    if (index !== targetIndex && !canDiscard(initializers[index]!, checker)) return undefined;
  }
  return {
    expression: target,
    evidence: { key: targetKey, fields: expression.properties.length },
  };
}

function containsDirectEval(node: ts.Node): boolean {
  let found = false;
  const visit = (current: ts.Node): void => {
    if (found) return;
    if (isDirectEval(current)) {
      found = true;
      return;
    }
    current.forEachChild(visit);
  };
  visit(node);
  return found;
}

function canDropDeclaration(
  declaration: ts.VariableDeclaration,
  statement: ts.VariableStatement,
  checker: ts.TypeChecker,
): { readonly ok: true; readonly references: number } | { readonly ok: false } {
  if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined)
    return { ok: false };
  if (!canDiscard(declaration.initializer, checker)) return { ok: false };
  const scope = statement.parent ? enclosingScope(statement) : undefined;
  if (!scope) return { ok: false };
  if (ts.isSourceFile(scope) || containsDirectEval(scope)) return { ok: false };
  const symbol = checker.getSymbolAtLocation(declaration.name);
  if (!symbol) return { ok: false };
  const references = findReferences(symbol, scope, checker);
  return references.length === 1 ? { ok: true, references: references.length } : { ok: false };
}

function canDropStatement(
  statement: ts.VariableStatement,
  checker: ts.TypeChecker,
): { readonly ok: true; readonly declarations: number } | { readonly ok: false } {
  if (statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
    return { ok: false };
  }
  if ((statement.declarationList.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) === 0) {
    return { ok: false };
  }
  const declarations = statement.declarationList.declarations;
  if (declarations.length === 0) return { ok: false };
  for (const declaration of declarations) {
    if (!canDropDeclaration(declaration, statement, checker).ok) return { ok: false };
  }
  return { ok: true, declarations: declarations.length };
}

function statementListVisitor(
  artifact: Artifact,
  context: ts.TransformationContext,
  visitNode: (node: ts.Node) => ts.Node,
): (statement: ts.Statement) => ts.Statement | undefined {
  const checker = artifact.program.getTypeChecker();
  return (statement) => {
    if (isInsideNoTransform(statement, artifact.noTransformNodes)) return statement;
    if (ts.isVariableStatement(statement)) {
      const drop = canDropStatement(statement, checker);
      if (drop.ok) {
        recordDecision(artifact, {
          site: siteOf(statement),
          optimization: "dead-code-elimination",
          status: "applied",
          reason: "removed unused pure local declaration",
          evidence: { declarations: drop.declarations },
          proof: new ProofBuilder()
            .pass("enumerate", "unused local declaration statement")
            .pass("unused-local", "all declared identifiers have no value references")
            .pass("pure-initializer", "all initializers are provably side-effect free")
            .applied(),
        });
        return undefined;
      }
    }
    return ts.visitEachChild(statement, visitNode, context) as ts.Statement;
  };
}

export const simplifyPass: Pass = {
  name: "simplify",
  transformer(artifact) {
    return (context) => {
      const factory = context.factory;
      const visit = (node: ts.Node): ts.Node => {
        if (isNoTransformRoot(node, artifact.noTransformNodes)) return node;

        if (ts.isSourceFile(node)) {
          const visitStatement = statementListVisitor(artifact, context, visit);
          return factory.updateSourceFile(
            node,
            node.statements
              .map(visitStatement)
              .filter((statement): statement is ts.Statement => statement !== undefined),
          );
        }

        if (ts.isBlock(node)) {
          const visitStatement = statementListVisitor(artifact, context, visit);
          return factory.updateBlock(
            node,
            node.statements
              .map(visitStatement)
              .filter((statement): statement is ts.Statement => statement !== undefined),
          );
        }

        const visited = ts.visitEachChild(node, visit, context);
        if (
          ts.isPropertyAccessExpression(visited) &&
          !isInsideNoTransform(visited, artifact.noTransformNodes)
        ) {
          const folded = objectLiteralPropertyRead(visited, artifact.program.getTypeChecker());
          if (folded) {
            recordDecision(artifact, {
              site: siteOf(node),
              optimization: "return-local-scalarization",
              status: "applied",
              reason: "folded an immediate local object field read",
              evidence: folded.evidence,
              proof: new ProofBuilder()
                .pass("enumerate", "immediate object literal field read")
                .pass("local-object", "object identity is unobserved by the immediate read")
                .pass("pure-residue", "all non-read fields are provably side-effect free")
                .applied(),
            });
            return ts.visitNode(folded.expression, visit, ts.isExpression);
          }
        }
        if (
          ts.isBinaryExpression(visited) &&
          !isInsideNoTransform(visited, artifact.noTransformNodes)
        ) {
          const folded = foldBinary(visited, factory);
          if (folded) {
            recordDecision(artifact, {
              site: siteOf(node),
              optimization: "constant-fold",
              status: "applied",
              reason: "folded literal-only expression",
              evidence: folded.evidence,
              proof: new ProofBuilder()
                .pass("enumerate", "literal binary expression")
                .pass(
                  "literal-fold",
                  "both operands are syntax literals with matching JavaScript result",
                )
                .applied(),
            });
            return folded.expression;
          }
        }
        return visited;
      };
      return (sourceFile) => ts.visitNode(sourceFile, visit, ts.isSourceFile);
    };
  },
};
