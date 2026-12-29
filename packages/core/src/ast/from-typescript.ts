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
  Identifier,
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
  isLetList,
} from "../analysis/evidence.ts";

import { siteOf, type Artifact } from "../artifact.ts";
import type { DecisionRecord } from "../decision.ts";
import { isNoTransformRoot } from "../analysis/no-transform.ts";
import { valueSymbol } from "../analysis/references.ts";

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

export interface AccumulatingLoop {
  readonly site: DecisionRecord["site"];
  readonly functionBody: object;
  readonly accumulatorIsPriorLet: boolean;
  readonly indexIsLet: boolean;
  readonly indexStartsAtZero: boolean;
  readonly stepIncrementsIndex: boolean;
  readonly bound: Identifier | undefined;
  readonly update: Expression;
  readonly bindingOf: (node: Identifier) => "parameter" | "index" | "accumulator" | undefined;
}

function declarationOf(list: ts.VariableDeclarationList | undefined) {
  if (list && isLetList(list) && list.declarations.length === 1) return list.declarations[0];
}

function asIdentifier(node: ts.Identifier): Identifier {
  return fromTypeScript(node) as Identifier;
}

function accumulatingUpdate(loop: ts.ForStatement) {
  const body = ts.isBlock(loop.statement)
    ? loop.statement.statements.length === 1 && loop.statement.statements[0]
    : loop.statement;
  if (!body || !ts.isExpressionStatement(body) || !ts.isBinaryExpression(body.expression)) return;
  const update = body.expression;
  if (update.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken && ts.isIdentifier(update.left))
    return { update, accumulator: update.left };
}

/** A syntax-only check before constructing the oracle for a native-only pass. */
export function hasAccumulatingLoop(code: string, fileName: string): boolean {
  const source = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
  const find = (node: ts.Node): true | undefined => {
    if (
      ts.isForStatement(node) &&
      ts.isBlock(node.parent) &&
      ts.isFunctionLike(node.parent.parent) &&
      accumulatingUpdate(node)
    )
      return true;
    return ts.forEachChild(node, find);
  };
  return find(source) === true;
}

/** Expose lexical facts for a direct loop statement and build the guarded edit
 * only when the optimization chooses its inputs. */
export function rewriteAccumulatingLoops(
  artifact: Artifact,
  unchangedIn: (source: ts.SourceFile) => (node: ts.Node) => boolean,
  chooseInputs: (loop: AccumulatingLoop) => readonly Identifier[] | undefined,
): ts.TransformerFactory<ts.SourceFile> {
  return (context) => (sourceFile) => {
    const checker = artifact.oracle.checker;
    const unchanged = unchangedIn(sourceFile);
    const { factory } = context;

    const rewrite = (
      loop: ts.ForStatement,
      update: ts.BinaryExpression,
      accumulator: ts.Identifier,
      condition: ts.BinaryExpression,
      inputs: ReadonlyMap<ts.Symbol, ts.Identifier>,
    ): ts.Statement => {
      const parameters = [...inputs];
      const carried = valueSymbol(accumulator, checker)!;
      const temp = factory.createUniqueName("_hyloSum");
      const aliases = new Map([
        [carried, temp] as const,
        ...parameters.map(([symbol]) => [symbol, factory.createUniqueName("_hyloNumber")] as const),
      ]);
      const numberLocal = (symbol: ts.Symbol, name: ts.Identifier) =>
        factory.createVariableDeclaration(
          aliases.get(symbol)!,
          undefined,
          undefined,
          factory.createPrefixUnaryExpression(ts.SyntaxKind.PlusToken, name),
        );
      const locals = (nodes: ts.VariableDeclaration[], flags: ts.NodeFlags) =>
        factory.createVariableStatement(
          undefined,
          factory.createVariableDeclarationList(nodes, flags),
        );
      const numeric: ts.Visitor = (node) => {
        if (ts.isIdentifier(node)) {
          const symbol = valueSymbol(node, checker);
          const alias = symbol && aliases.get(symbol);
          if (alias)
            return ts.setSourceMapRange(factory.createPartiallyEmittedExpression(alias), node);
        }
        return ts.visitEachChild(node, numeric, context);
      };

      // The guard reads initialized function-local bindings only. Once it passes,
      // the loop performs number arithmetic exclusively, so it cannot run user code
      // or make the accumulator observable until the loop exits.
      const guard = [accumulator, ...inputs.values()]
        .map((input) =>
          factory.createStrictEquality(
            factory.createTypeOfExpression(input),
            factory.createStringLiteral("number"),
          ),
        )
        .reduce((left, right) => factory.createLogicalAnd(left, right));
      const fastLoop = ts.setSourceMapRange(
        factory.createForStatement(
          loop.initializer,
          ts.visitNode(condition, numeric, ts.isExpression),
          loop.incrementor,
          factory.createExpressionStatement(ts.visitNode(update, numeric, ts.isExpression)!),
        ),
        loop,
      );
      return factory.createIfStatement(
        guard,
        factory.createBlock(
          [
            locals(
              parameters.map(([symbol, name]) => numberLocal(symbol, name)),
              ts.NodeFlags.Const,
            ),
            locals([numberLocal(carried, accumulator)], ts.NodeFlags.Let),
            fastLoop,
            factory.createExpressionStatement(factory.createAssignment(accumulator, temp)),
          ],
          true,
        ),
        factory.createBlock([loop], true),
      );
    };

    const inspect = (
      loop: ts.ForStatement,
      previous: ts.Statement | undefined,
      functionBody: ts.Block,
      parameters: ReadonlySet<ts.Symbol>,
    ): ts.Statement | undefined => {
      const shape = accumulatingUpdate(loop);
      if (!shape) return;
      const { update, accumulator } = shape;
      const carried = valueSymbol(accumulator, checker);
      const local = declarationOf(
        previous && ts.isVariableStatement(previous) ? previous.declarationList : undefined,
      );
      const initializer = loop.initializer;
      const decl = declarationOf(
        initializer && ts.isVariableDeclarationList(initializer) ? initializer : undefined,
      );
      const index =
        decl && ts.isIdentifier(decl.name) ? valueSymbol(decl.name, checker) : undefined;
      const step = loop.incrementor;
      const condition =
        loop.condition && ts.isBinaryExpression(loop.condition) ? loop.condition : undefined;
      const bound =
        condition &&
        condition.operatorToken.kind === ts.SyntaxKind.LessThanToken &&
        index &&
        ts.isIdentifier(condition.left) &&
        valueSymbol(condition.left, checker) === index &&
        ts.isIdentifier(condition.right)
          ? asIdentifier(condition.right)
          : undefined;
      const lookup = new Map<Identifier, { name: ts.Identifier; symbol: ts.Symbol }>();
      const selected = chooseInputs({
        site: siteOf(loop),
        functionBody,
        accumulatorIsPriorLet: !!local?.initializer && carried?.valueDeclaration === local,
        indexIsLet: decl !== undefined,
        indexStartsAtZero:
          !!decl?.initializer &&
          ts.isNumericLiteral(decl.initializer) &&
          Number(decl.initializer.text) === 0,
        stepIncrementsIndex:
          !!index &&
          !!step &&
          (ts.isPrefixUnaryExpression(step) || ts.isPostfixUnaryExpression(step)) &&
          step.operator === ts.SyntaxKind.PlusPlusToken &&
          ts.isIdentifier(step.operand) &&
          valueSymbol(step.operand, checker) === index,
        bound,
        update: fromTypeScript(update.right),
        bindingOf(node) {
          const name = expressionOrigin.get(node);
          if (!name || !ts.isIdentifier(name)) return;
          const symbol = valueSymbol(name, checker);
          if (!symbol) return;
          if (symbol === carried) return "accumulator";
          if (symbol === index) return "index";
          if (parameters.has(symbol)) {
            lookup.set(node, { name, symbol });
            return "parameter";
          }
        },
      });
      if (!selected || !condition || !carried) return;
      const inputs = new Map<ts.Symbol, ts.Identifier>();
      for (const entry of selected) {
        const found = lookup.get(entry);
        if (!found) return;
        inputs.set(found.symbol, found.name);
      }
      return rewrite(loop, update, accumulator, condition, inputs);
    };

    const visit: ts.Visitor = (node) => {
      if (isNoTransformRoot(node, artifact.noTransformNodes)) return node;
      if (
        ts.isFunctionLike(node) &&
        "body" in node &&
        node.body &&
        ts.isBlock(node.body) &&
        unchanged(ts.getOriginalNode(node))
      ) {
        const body = node.body;
        const parameters = new Set<ts.Symbol>();
        for (const parameter of node.parameters) {
          if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken) continue;
          const symbol = valueSymbol(parameter.name, checker);
          if (symbol?.valueDeclaration === parameter) parameters.add(symbol);
        }
        const rewritten = body.statements.map(
          (statement, index) =>
            (ts.isForStatement(statement) &&
              inspect(statement, body.statements[index - 1], body, parameters)) ||
            ts.visitNode(statement, visit, ts.isStatement)!,
        );
        const nextBody = rewritten.some((statement, index) => statement !== body.statements[index])
          ? factory.updateBlock(body, rewritten)
          : body;
        return ts.visitEachChild(
          node,
          (child) => (child === body ? nextBody : visit(child)),
          context,
        );
      }
      return ts.visitEachChild(node, visit, context);
    };
    return ts.visitEachChild(sourceFile, visit, context);
  };
}
