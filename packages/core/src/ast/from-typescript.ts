// The TypeScript adapter for the AST seam.
//
// This file is allowed to know about TypeScript. Nothing else under src/ast/ is,
// and packages/core/ast-seam-allowlist.txt is what enforces that.
//
// When TS 7.1 lands, or if the frontend moves to oxc, this file is what gets
// rewritten. That is the whole point of the seam: one adapter instead of the
// ~14,000 coupled sites measured in the Stage 0 plan.
//
// Conversion is memoized per node. A consumer can therefore call across the
// seam without the migration having to convert whole source files up front,
// which is what lets files move onto it one at a time.

import * as ts from "typescript";
import type {
  ArrayLiteralExpression,
  BinaryOperator,
  Expression,
  ObjectLiteralExpression,
  ObjectLiteralMember,
  PrefixOperator,
  PropertyAccessExpression,
  ShorthandPropertyAssignment,
  Span,
} from "./nodes.ts";
import type { PropertyFacts } from "./facts.ts";
import {
  isInitializedRead,
  isOwnDataRead,
  isPlainPrimitive,
  isReadableThis,
} from "../analysis/evidence.ts";

const cache = new WeakMap<ts.Node, Expression>();

// Which TypeScript node a converted member access came from.
//
// The fact provider needs to ask the checker about the original node, but the
// seam's node types must not carry a TypeScript handle -- a consumer depends on
// the QUESTION, not on who answers it. A side map keeps both true: the node
// stays clean, and all TypeScript knowledge stays in this file.
const memberOrigin = new WeakMap<PropertyAccessExpression, ts.PropertyAccessExpression>();
const expressionOrigin = new WeakMap<Expression, ts.Expression>();
const shorthandOrigin = new WeakMap<ShorthandPropertyAssignment, ts.Identifier>();

function spanOf(node: ts.Node): Span {
  const file = node.getSourceFile();
  if (!file) return { file: "<unknown>", line: 0, column: 0 };
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
  // TypeScript counts from 0; a debugger and a human both count from 1.
  return { file: file.fileName, line: line + 1, column: character + 1 };
}

const BINARY_OPERATORS = new Map<ts.SyntaxKind, BinaryOperator>([
  [ts.SyntaxKind.PlusToken, "+"],
  [ts.SyntaxKind.MinusToken, "-"],
  [ts.SyntaxKind.AsteriskToken, "*"],
  [ts.SyntaxKind.SlashToken, "/"],
  [ts.SyntaxKind.PercentToken, "%"],
  [ts.SyntaxKind.AsteriskAsteriskToken, "**"],
  [ts.SyntaxKind.LessThanToken, "<"],
  [ts.SyntaxKind.GreaterThanToken, ">"],
  [ts.SyntaxKind.LessThanEqualsToken, "<="],
  [ts.SyntaxKind.GreaterThanEqualsToken, ">="],
  [ts.SyntaxKind.EqualsEqualsToken, "=="],
  [ts.SyntaxKind.ExclamationEqualsToken, "!="],
  [ts.SyntaxKind.EqualsEqualsEqualsToken, "==="],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, "!=="],
  [ts.SyntaxKind.AmpersandAmpersandToken, "&&"],
  [ts.SyntaxKind.BarBarToken, "||"],
  [ts.SyntaxKind.QuestionQuestionToken, "??"],
  [ts.SyntaxKind.AmpersandToken, "&"],
  [ts.SyntaxKind.BarToken, "|"],
  [ts.SyntaxKind.CaretToken, "^"],
  [ts.SyntaxKind.LessThanLessThanToken, "<<"],
  [ts.SyntaxKind.GreaterThanGreaterThanToken, ">>"],
  [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken, ">>>"],
  [ts.SyntaxKind.InKeyword, "in"],
  [ts.SyntaxKind.InstanceOfKeyword, "instanceof"],
  [ts.SyntaxKind.CommaToken, ","],
]);

const PREFIX_OPERATORS = new Map<ts.SyntaxKind, PrefixOperator>([
  [ts.SyntaxKind.PlusToken, "+"],
  [ts.SyntaxKind.MinusToken, "-"],
  [ts.SyntaxKind.TildeToken, "~"],
  [ts.SyntaxKind.ExclamationToken, "!"],
  [ts.SyntaxKind.PlusPlusToken, "++"],
  [ts.SyntaxKind.MinusMinusToken, "--"],
]);

function unsupported(node: ts.Node): Expression {
  // Name the construct rather than saying "unknown". The contract's proof
  // frontier rule wants an exact blocking predicate, and a consumer can only
  // report one if the seam hands it a name.
  return {
    kind: "Unsupported",
    description: ts.SyntaxKind[node.kind] ?? `kind ${String(node.kind)}`,
    span: spanOf(node),
  };
}

function convertObjectMember(prop: ts.ObjectLiteralElementLike): ObjectLiteralMember {
  const span = spanOf(prop);
  if (ts.isPropertyAssignment(prop)) {
    // Both evaluating a computed key and converting it to a property key may call user code.
    if (ts.isComputedPropertyName(prop.name)) return { kind: "UnsupportedMember", span };
    return { kind: "PropertyAssignment", initializer: fromTypeScript(prop.initializer), span };
  }
  if (ts.isShorthandPropertyAssignment(prop)) {
    const shorthand: ShorthandPropertyAssignment = {
      kind: "ShorthandPropertyAssignment",
      name: prop.name.text,
      span,
    };
    shorthandOrigin.set(shorthand, prop.name);
    return shorthand;
  }
  if (ts.isSpreadAssignment(prop)) {
    return { kind: "SpreadElement", expression: fromTypeScript(prop.expression), span };
  }
  // Methods, getters, setters.
  return { kind: "UnsupportedMember", span };
}

/**
 * Convert a TypeScript expression into a seam expression.
 *
 * Anything not mirrored becomes `Unsupported`, which every consumer already
 * treats conservatively. That is what makes this safe to adopt one file at a
 * time: an unmirrored node behaves exactly as an unrecognised node always did.
 */
export function fromTypeScript(node: ts.Expression): Expression {
  const memo = cache.get(node);
  if (memo) return memo;
  const converted = convert(node);
  cache.set(node, converted);
  expressionOrigin.set(converted, node);
  return converted;
}

function convert(node: ts.Expression): Expression {
  const span = spanOf(node);

  switch (node.kind) {
    case ts.SyntaxKind.TrueKeyword:
      return { kind: "BooleanLiteral", value: true, span };
    case ts.SyntaxKind.FalseKeyword:
      return { kind: "BooleanLiteral", value: false, span };
    case ts.SyntaxKind.NullKeyword:
      return { kind: "NullLiteral", span };
    case ts.SyntaxKind.ThisKeyword:
      return { kind: "ThisExpression", span };
  }

  if (ts.isIdentifier(node)) return { kind: "Identifier", text: node.text, span };
  if (ts.isNumericLiteral(node)) return { kind: "NumericLiteral", text: node.text, span };
  if (ts.isBigIntLiteral(node)) return { kind: "BigIntLiteral", text: node.text, span };
  if (ts.isStringLiteral(node)) return { kind: "StringLiteral", text: node.text, span };
  if (ts.isNoSubstitutionTemplateLiteral(node)) {
    return { kind: "NoSubstitutionTemplateLiteral", text: node.text, span };
  }
  if (ts.isRegularExpressionLiteral(node)) {
    return { kind: "RegularExpressionLiteral", text: node.text, span };
  }
  if (ts.isFunctionExpression(node)) return { kind: "FunctionExpression", span };
  if (ts.isArrowFunction(node)) return { kind: "ArrowFunction", span };

  if (ts.isParenthesizedExpression(node)) {
    return { kind: "ParenthesizedExpression", expression: fromTypeScript(node.expression), span };
  }
  if (ts.isAsExpression(node)) {
    return {
      kind: "TypeOnlyExpression",
      spelling: "as",
      expression: fromTypeScript(node.expression),
      span,
    };
  }
  if (ts.isTypeAssertionExpression(node)) {
    return {
      kind: "TypeOnlyExpression",
      spelling: "type-assertion",
      expression: fromTypeScript(node.expression),
      span,
    };
  }
  if (ts.isNonNullExpression(node)) {
    return {
      kind: "TypeOnlyExpression",
      spelling: "non-null",
      expression: fromTypeScript(node.expression),
      span,
    };
  }
  if (ts.isSatisfiesExpression(node)) {
    return {
      kind: "TypeOnlyExpression",
      spelling: "satisfies",
      expression: fromTypeScript(node.expression),
      span,
    };
  }

  if (ts.isPrefixUnaryExpression(node)) {
    const operator = PREFIX_OPERATORS.get(node.operator);
    if (!operator) return unsupported(node);
    return {
      kind: "PrefixUnaryExpression",
      operator,
      operand: fromTypeScript(node.operand),
      span,
    };
  }

  if (ts.isBinaryExpression(node)) {
    // Assignment forms all collapse to "assign": every consumer so far treats
    // them alike, because they mutate.
    const operator = BINARY_OPERATORS.get(node.operatorToken.kind) ?? "assign";
    return {
      kind: "BinaryExpression",
      operator,
      left: fromTypeScript(node.left),
      right: fromTypeScript(node.right),
      span,
    };
  }

  if (ts.isConditionalExpression(node)) {
    return {
      kind: "ConditionalExpression",
      condition: fromTypeScript(node.condition),
      whenTrue: fromTypeScript(node.whenTrue),
      whenFalse: fromTypeScript(node.whenFalse),
      span,
    };
  }

  if (ts.isPropertyAccessExpression(node)) {
    // A private name (`a.#b`) is not a member lookup the seam models yet.
    if (!ts.isIdentifier(node.name)) return unsupported(node);
    const access: PropertyAccessExpression = {
      kind: "PropertyAccessExpression",
      expression: fromTypeScript(node.expression),
      name: node.name.text,
      span,
    };
    memberOrigin.set(access, node);
    return access;
  }

  if (ts.isObjectLiteralExpression(node)) {
    const literal: ObjectLiteralExpression = {
      kind: "ObjectLiteralExpression",
      properties: node.properties.map(convertObjectMember),
      span,
    };
    return literal;
  }

  if (ts.isArrayLiteralExpression(node)) {
    const literal: ArrayLiteralExpression = {
      kind: "ArrayLiteralExpression",
      elements: node.elements.map((el) =>
        ts.isSpreadElement(el)
          ? {
              kind: "SpreadElement" as const,
              expression: fromTypeScript(el.expression),
              span: spanOf(el),
            }
          : fromTypeScript(el),
      ),
      span,
    };
    return literal;
  }

  if (ts.isSpreadElement(node)) {
    return { kind: "SpreadElement", expression: fromTypeScript(node.expression), span };
  }

  return unsupported(node);
}

/**
 * The facts, answered from the code of the file.
 *
 * The checker resolves each name to its declaration. Nothing here reads a
 * type: see analysis/evidence.ts for the rules and why a type is not proof.
 */
export function typeScriptPropertyFacts(
  checker: ts.TypeChecker,
  given?: ReadonlySet<ts.Symbol>,
): PropertyFacts {
  const isGiven = (name: ts.Node): boolean => {
    if (given === undefined || !ts.isIdentifier(name)) return false;
    const symbol = ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
    return symbol !== undefined && given.has(symbol);
  };
  return {
    isDataPropertyAccess(node) {
      const origin = memberOrigin.get(node);
      // A node this adapter did not build, so nothing can be resolved about it.
      // Unknown means impure, which is the sound direction.
      return origin !== undefined && isOwnDataRead(origin, checker);
    },
    isReadable(node) {
      if (node.kind === "ShorthandPropertyAssignment") {
        const name = shorthandOrigin.get(node);
        return name !== undefined && (isGiven(name) || isInitializedRead(name, checker));
      }
      const origin = expressionOrigin.get(node);
      if (!origin) return false;
      if (node.kind === "ThisExpression") return isReadableThis(origin);
      return ts.isIdentifier(origin) && (isGiven(origin) || isInitializedRead(origin, checker));
    },
    isPlainPrimitive(node) {
      const origin = expressionOrigin.get(node);
      return origin !== undefined && isPlainPrimitive(origin, checker, given);
    },
  };
}
