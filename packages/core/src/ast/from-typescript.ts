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
  isLexicalList,
  isConstList,
} from "../analysis/evidence.ts";

import { recordDecision, siteOf, type Artifact } from "../artifact.ts";
import type { DecisionRecord } from "../decision.ts";
import { isNoTransformRoot } from "../analysis/no-transform.ts";
import { valueSymbol } from "../analysis/references.ts";

import type { Pass } from "../pass.ts";

// The first pass prints a separate typed script. The second runs on the same
// original source, so fallback locations still map to the user's TypeScript.
export function typedHermesPasses(
  typedKernel: typeof import("../typed-kernel.ts").typedKernel,
  moduleOptIn: boolean,
  slotFor: (source: string) => string,
  simd = false,
  typedFloatArrays = false,
): {
  typed: Pass;
  dispatch: Pass;
} {
  const slots = new Map<
    number,
    {
      key: string;
      views: ReadonlySet<string> | undefined;
      realViews: ReadonlyMap<string, number> | undefined;
    }
  >();
  const name = "hermes-typed-kernel";
  const f = ts.factory;
  const key = (slot: string) =>
    f.createElementAccessExpression(f.createIdentifier("globalThis"), f.createStringLiteral(slot));

  const typed: Pass = {
    name,
    transformer: (artifact) => (context) => (file) => {
      // The proof covers every local initializer and subsequent assignment.
      // Give the typed frontend explicit Number facts for loop-carried values.
      const entries: ts.Statement[] = [];
      const any = () => f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
      const number = () => f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
      // A local binding could intercept dispatch. For JS scripts the checker
      // can report property assignments as declarations and omit conflicting
      // lexical names, so test bindings in the syntax itself.
      function bindsGlobal(node: ts.Node): boolean {
        if (ts.isIdentifier(node) && node.text === "globalThis") {
          const parent = node.parent;
          return (
            (ts.isVariableDeclaration(parent) ||
              ts.isBindingElement(parent) ||
              ts.isParameter(parent) ||
              ts.isImportClause(parent) ||
              ts.isNamespaceImport(parent) ||
              ts.isImportSpecifier(parent) ||
              ts.isImportEqualsDeclaration(parent) ||
              ts.isFunctionDeclaration(parent) ||
              ts.isClassDeclaration(parent) ||
              ts.isEnumDeclaration(parent) ||
              ts.isModuleDeclaration(parent)) &&
            parent.name === node
          );
        }
        return !!ts.forEachChild(node, (child) => bindsGlobal(child) || undefined);
      }
      const shadowed = bindsGlobal(file);
      const lerpEnabled = simd && !usesFloatIntrinsic(file, new Set([floatLerpIntrinsic]));
      const floatsEnabled =
        typedFloatArrays && !usesFloatIntrinsic(file, new Set([floatRangeGuard]));
      if (!shadowed && !artifact.program.getSyntacticDiagnostics(file).length) {
        for (const node of file.statements) {
          if (!ts.isFunctionDeclaration(node) || !node.body || artifact.noTransformNodes.has(node))
            continue;
          if (
            !moduleOptIn &&
            !ts.getJSDocTags(node).some((tag) => tag.tagName.text === "hyloTyped")
          )
            continue;
          const kernel = typedKernel(node);
          if (!kernel) continue;
          const views = "views" in kernel ? kernel.views : undefined;
          const numbers = "numbers" in kernel ? kernel.numbers : undefined;
          const realViews =
            floatsEnabled && views && hasKernelMarker(node, "hyloTypedFloat")
              ? new Map(
                  node.parameters.flatMap((param) => {
                    const width = floatParameterWidth(param);
                    return width && ts.isIdentifier(param.name)
                      ? [[param.name.text, width] as const]
                      : [];
                  }),
                )
              : undefined;
          const aliases = new Map<string, ts.Identifier>();
          for (const view of realViews?.keys() ?? [])
            aliases.set(view, f.createUniqueName("__hyloView"));
          const lerpViews =
            lerpEnabled && numbers && hasKernelMarker(node, "hyloSimd")
              ? new Set(
                  node.parameters.flatMap((param) =>
                    ts.isIdentifier(param.name) && floatParameterWidth(param) === 64
                      ? [param.name.text]
                      : [],
                  ),
                )
              : undefined;
          let lerp: ts.Identifier | undefined;
          const annotate: ts.Visitor = (child) => {
            if (lerpViews?.size && numbers && ts.isForStatement(child)) {
              const args = nestedFloatLerp(child, lerpViews, numbers);
              if (args) {
                lerp ??= f.createUniqueName("__hyloLerp");
                const call = f.createCallExpression(lerp, undefined, args);
                const initial = f.createConditionalExpression(
                  lerp,
                  undefined,
                  call,
                  undefined,
                  f.createNumericLiteral(0),
                );
                return resumeFloatLoop(annotatedFor(child), initial);
              }
            }
            if (realViews && numbers) {
              const access = typedFloatAccess(child, aliases, numbers, annotate);
              if (access) return access;
            }
            if (ts.isVariableDeclaration(child) && ts.isIdentifier(child.name) && !child.type)
              return f.updateVariableDeclaration(
                child,
                child.name,
                undefined,
                !numbers || numbers.has(child.name.text) ? number() : any(),
                ts.visitNode(child.initializer, annotate, ts.isExpression),
              );
            return ts.visitEachChild(child, annotate, context);
          };
          const annotatedFor = (child: ts.ForStatement) =>
            ts.visitEachChild(child, annotate, context);

          // Typed parameters alone can silently reinterpret JS values. A local
          // assignment from any to number emits a checked cast on entry.
          const args = kernel.params.map(() => f.createUniqueName("__hyloArg"));
          const inputs = args.map((arg) =>
            f.createParameterDeclaration(undefined, undefined, arg, undefined, any()),
          );
          const bindings = node.parameters.map((param, i) => {
            const name = kernel.params[i]!;
            const width = realViews?.get(name);
            return f.createVariableDeclaration(
              param.name,
              undefined,
              width
                ? f.createTypeReferenceNode(`Float${width}Array`)
                : views?.has(name)
                  ? any()
                  : number(),
              args[i],
            );
          });
          const init = f.createVariableStatement(
            undefined,
            f.createVariableDeclarationList(bindings, ts.NodeFlags.Let),
          );
          const statements = ts.visitEachChild(node.body, annotate, context).statements;
          const native = f.createIdentifier(floatLerpIntrinsic);
          const viewAliases = aliases.size
            ? [
                f.createVariableStatement(
                  undefined,
                  f.createVariableDeclarationList(
                    [...aliases].map(([view, alias]) =>
                      f.createVariableDeclaration(
                        alias,
                        undefined,
                        any(),
                        f.createIdentifier(view),
                      ),
                    ),
                    ts.NodeFlags.Const,
                  ),
                ),
              ]
            : [];
          const nativeLerp = lerp
            ? [
                f.createVariableStatement(
                  undefined,
                  f.createVariableDeclarationList(
                    [
                      f.createVariableDeclaration(
                        lerp,
                        undefined,
                        any(),
                        f.createConditionalExpression(
                          f.createStrictEquality(
                            f.createTypeOfExpression(native),
                            f.createStringLiteral("function"),
                          ),
                          undefined,
                          native,
                          undefined,
                          f.createVoidZero(),
                        ),
                      ),
                    ],
                    ts.NodeFlags.Const,
                  ),
                ),
              ]
            : [];
          const entry = f.createFunctionExpression(
            undefined,
            undefined,
            undefined,
            undefined,
            inputs,
            "numberResult" in kernel && !kernel.numberResult ? any() : number(),
            f.createBlock(
              [
                ...(views
                  ? [f.createExpressionStatement(f.createStringLiteral("use strict"))]
                  : []),
                init,
                ...viewAliases,
                ...nativeLerp,
                ...statements,
              ],
              true,
            ),
          );
          // Identical function text may have different dispatch requirements.
          // JSDoc and file-level conflicts can change which variants are emitted.
          const variant = (realViews ? "\0checked-float" : "") + (lerp ? "\0simd-lerp" : "");
          const slot = slotFor(node.getText(file) + variant);
          slots.set(node.pos, { key: slot, views, realViews });
          entries.push(f.createExpressionStatement(f.createAssignment(key(slot), entry)));
          recordDecision(artifact, {
            optimization: name,
            status: "applied",
            site: siteOf(node),
            reason: realViews
              ? "checked scalar inputs and guarded typed float element access"
              : lerp
                ? "checked scalars and dynamic arrays with guarded interpolation loops"
                : views
                  ? "checked scalar inputs with dynamic array element access"
                  : "isolated numeric function with checked scalar inputs",
          });
        }
      }
      return f.updateSourceFile(file, entries);
    },
  };

  const dispatch: Pass = {
    name,
    transformer: (artifact) => () => (file) => {
      if (artifact.optimizationRound !== 1) return file;
      return f.updateSourceFile(
        file,
        file.statements.map((node) => {
          const slot = slots.get(node.pos);
          if (!slot || !ts.isFunctionDeclaration(node) || !node.body) return node;
          const args = node.parameters.map((param) => param.name as ts.Identifier);
          const global = f.createIdentifier("globalThis");
          const available = f.createLogicalAnd(
            f.createStrictEquality(
              f.createTypeOfExpression(global),
              f.createStringLiteral("object"),
            ),
            f.createStrictInequality(global, f.createNull()),
          );
          let condition = args.reduceRight<ts.Expression>(
            (rest, arg) =>
              slot.views?.has(arg.text)
                ? rest
                : f.createLogicalAnd(
                    f.createStrictEquality(
                      f.createTypeOfExpression(arg),
                      f.createStringLiteral("number"),
                    ),
                    rest,
                  ),
            available,
          );
          if (slot.realViews) {
            const guard = f.createIdentifier(floatRangeGuard);
            const found = f.createStrictEquality(
              f.createTypeOfExpression(guard),
              f.createStringLiteral("function"),
            );
            const admitted = args.reduce<ts.Expression>((check, arg) => {
              const width = slot.realViews?.get(arg.text);
              return width
                ? f.createLogicalAnd(
                    check,
                    f.createCallExpression(guard, undefined, [
                      arg,
                      f.createNumericLiteral(width),
                      f.createNumericLiteral(0),
                      f.createNumericLiteral(0),
                    ]),
                  )
                : check;
            }, found);
            condition = f.createLogicalAnd(condition, admitted);
          }
          const entry = f.createUniqueName("__hyloEntry");
          const lookup = f.createVariableStatement(
            undefined,
            f.createVariableDeclarationList(
              [f.createVariableDeclaration(entry, undefined, undefined, key(slot.key))],
              ts.NodeFlags.Const,
            ),
          );
          const invoke = f.createIfStatement(
            f.createStrictEquality(
              f.createTypeOfExpression(entry),
              f.createStringLiteral("function"),
            ),
            f.createReturnStatement(f.createCallExpression(entry, undefined, args)),
          );
          const guard = f.createIfStatement(condition, f.createBlock([lookup, invoke], true));
          recordDecision(artifact, {
            optimization: name,
            status: "applied",
            site: siteOf(node),
            reason: slot.views
              ? "dispatch checked scalars with dynamic arrays and retain the JavaScript fallback"
              : "dispatch number inputs to Static Hermes and retain the JavaScript fallback",
          });
          return f.updateFunctionDeclaration(
            node,
            node.modifiers,
            node.asteriskToken,
            node.name,
            node.typeParameters,
            node.parameters,
            node.type,
            f.updateBlock(node.body, [guard, ...node.body.statements]),
          );
        }),
      );
    },
  };
  return { typed, dispatch };
}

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

export interface KernelLocal {
  readonly constant: boolean;
  readonly name: string;
  readonly initial: Expression;
}

export interface KernelUpdate {
  readonly name: string;
  readonly value: Expression | undefined;
}

export type KernelStatement =
  | { readonly kind: "local"; readonly local: KernelLocal }
  | { readonly kind: "update"; readonly update: KernelUpdate }
  | { readonly kind: "block"; readonly statements: readonly KernelStatement[] }
  | {
      readonly kind: "for";
      readonly local: KernelLocal;
      readonly condition: Expression;
      readonly step: KernelUpdate;
      readonly body: KernelStatement;
    };

interface KernelDeclaration {
  readonly name: string;
  readonly params: string[];
  readonly statements: readonly KernelStatement[];
  readonly result: Expression;
}

const KERNEL_ASSIGNMENTS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
]);

function kernelLocal(list: ts.VariableDeclarationList): KernelLocal | undefined {
  if (!isLexicalList(list)) return;
  if (list.declarations.length !== 1) return;
  const declaration = list.declarations[0]!;
  if (
    !ts.isIdentifier(declaration.name) ||
    declaration.exclamationToken ||
    (declaration.type && declaration.type.kind !== ts.SyntaxKind.NumberKeyword) ||
    !declaration.initializer
  )
    return;
  return {
    constant: isConstList(list),
    name: declaration.name.text,
    initial: fromTypeScript(declaration.initializer),
  };
}

function kernelUpdate(node: ts.Expression): KernelUpdate | undefined {
  if (
    ts.isBinaryExpression(node) &&
    KERNEL_ASSIGNMENTS.has(node.operatorToken.kind) &&
    ts.isIdentifier(node.left)
  )
    return { name: node.left.text, value: fromTypeScript(node.right) };
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken) &&
    ts.isIdentifier(node.operand)
  )
    return { name: node.operand.text, value: undefined };
}

function kernelStatements(nodes: readonly ts.Statement[]): KernelStatement[] | undefined {
  const statements: KernelStatement[] = [];
  for (const node of nodes) {
    const statement = kernelStatement(node);
    if (!statement) return;
    statements.push(statement);
  }
  return statements;
}

function kernelStatement(node: ts.Statement): KernelStatement | undefined {
  if (ts.isVariableStatement(node) && !node.modifiers?.length) {
    const local = kernelLocal(node.declarationList);
    if (local) return { kind: "local", local };
  } else if (ts.isExpressionStatement(node)) {
    const update = kernelUpdate(node.expression);
    if (update) return { kind: "update", update };
  } else if (ts.isBlock(node)) {
    const statements = kernelStatements(node.statements);
    if (statements) return { kind: "block", statements };
  } else if (
    ts.isForStatement(node) &&
    node.initializer &&
    ts.isVariableDeclarationList(node.initializer) &&
    node.condition &&
    node.incrementor &&
    (ts.isBlock(node.statement) || ts.isExpressionStatement(node.statement))
  ) {
    const local = kernelLocal(node.initializer);
    const step = kernelUpdate(node.incrementor);
    const body = kernelStatement(node.statement);
    if (local && step && body)
      return { kind: "for", local, condition: fromTypeScript(node.condition), step, body };
  }
}

function hasKernelParseError(node: ts.Node): boolean {
  return !!(
    node.flags & ts.NodeFlags.ThisNodeHasError ||
    ts.forEachChild(node, (child) => (hasKernelParseError(child) ? true : undefined))
  );
}

function kernelBody(
  node: ts.FunctionDeclaration,
  result = ts.SyntaxKind.NumberKeyword,
): ts.Block | undefined {
  const file = node.parent;
  if (
    !file ||
    !ts.isSourceFile(file) ||
    file.isDeclarationFile ||
    ts.getOriginalNode(node) !== node ||
    (node.flags & ts.NodeFlags.Synthesized) !== 0 ||
    node.modifiers?.some((modifier) => modifier.kind !== ts.SyntaxKind.ExportKeyword) ||
    !node.name ||
    node.asteriskToken ||
    node.typeParameters ||
    node.parameters.length === 0 ||
    (node.type && node.type.kind !== result) ||
    !node.body ||
    hasKernelParseError(node)
  )
    return;
  const name = node.name.text;
  if (
    file.statements.some(
      (other) => other !== node && ts.isFunctionDeclaration(other) && other.name?.text === name,
    )
  )
    return;
  return node.body;
}

/** Project only the syntax the scalar kernel proof can check. */
export function fromTypeScriptKernel(node: ts.FunctionDeclaration): KernelDeclaration | undefined {
  const body = kernelBody(node);
  if (!body) return;
  const params: string[] = [];
  for (const parameter of node.parameters) {
    if (
      !ts.isIdentifier(parameter.name) ||
      (parameter.type && parameter.type.kind !== ts.SyntaxKind.NumberKeyword) ||
      parameter.questionToken ||
      parameter.dotDotDotToken ||
      parameter.initializer ||
      parameter.modifiers?.length
    )
      return;
    params.push(parameter.name.text);
  }

  const returned = body.statements.at(-1);
  if (!returned || !ts.isReturnStatement(returned) || !returned.expression) return;
  const statements = kernelStatements(body.statements.slice(0, -1));
  if (!statements) return;
  return { name: node.name!.text, params, statements, result: fromTypeScript(returned.expression) };
}

export interface ArrayKernel {
  name: string;
  params: string[];
  views: ReadonlySet<string>;
  numbers: ReadonlySet<string>;
  numberResult: boolean;
}

function kernelInStrictFile(file: ts.SourceFile): boolean {
  if (ts.isExternalModule(file)) return true;
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    const quoted = statement.expression.getText(file);
    if (quoted === '"use strict"' || quoted === "'use strict'") return true;
  }
  return false;
}

/** Types in this lane describe only scalar locals. All view operations stay dynamic. */
export function fromTypeScriptArrayKernel(
  node: ts.FunctionDeclaration,
  usableName: (name: string) => boolean,
): ArrayKernel | undefined {
  const body = kernelBody(node);
  if (!body || !usableName(node.name!.text) || !kernelInStrictFile(node.getSourceFile())) return;
  const declaration = node.name!.text;
  const declared = new Set([declaration]);
  const params: string[] = [];
  const views = new Set<string>();
  const values = new Map<string, ts.Expression[]>();
  const required = new Set<string>();
  const touched = new Set<string>();
  const constants = new Set<string>();
  const returns: ts.Expression[] = [];

  function declare(name: string): boolean {
    if (!usableName(name) || declared.has(name)) return false;
    declared.add(name);
    return true;
  }

  for (const param of node.parameters) {
    if (
      !ts.isIdentifier(param.name) ||
      param.questionToken ||
      param.dotDotDotToken ||
      param.initializer ||
      param.modifiers?.length ||
      !declare(param.name.text)
    )
      return;
    const name = param.name.text;
    const type = param.type;
    params.push(name);
    if (
      type &&
      ts.isTypeReferenceNode(type) &&
      !type.typeArguments &&
      ts.isIdentifier(type.typeName)
    ) {
      const kind = type.typeName.text;
      if (kind !== "Float32Array" && kind !== "Float64Array") return;
      views.add(name);
    } else if (!type || type.kind === ts.SyntaxKind.NumberKeyword) {
      values.set(name, []);
      required.add(name);
    } else return;
  }
  if (!views.size || !ts.isReturnStatement(body.statements.at(-1) ?? body)) return;

  const numericOps = new Set(["+", "-", "*", "/", "%"]);
  const valueOps = new Set([...numericOps, "<", "<=", ">", ">=", "===", "!=="]);

  function readView(access: ts.ElementAccessExpression, visible: ReadonlySet<string>): boolean {
    if (access.questionDotToken || !ts.isIdentifier(access.expression)) return false;
    const name = access.expression.text;
    if (!views.has(name) || !expression(access.argumentExpression, visible)) return false;
    touched.add(name);
    return true;
  }

  // A visible scalar can remain any. No expression proving a Number relies on a view read.
  function expression(
    value: ts.Expression,
    visible: ReadonlySet<string>,
    numeric = false,
  ): boolean {
    if (ts.isNumericLiteral(value)) return true;
    if (ts.isIdentifier(value)) return visible.has(value.text);
    if (ts.isParenthesizedExpression(value)) return expression(value.expression, visible, numeric);
    if (ts.isPrefixUnaryExpression(value)) {
      const op = PREFIX_OPERATORS.get(value.operator);
      return (
        (op === "+" || op === "-" || (!numeric && op === "!")) &&
        expression(value.operand, visible, numeric)
      );
    }
    if (ts.isBinaryExpression(value)) {
      const op = BINARY_OPERATORS.get(value.operatorToken.kind);
      return (
        !!op &&
        (numeric ? numericOps : valueOps).has(op) &&
        expression(value.left, visible, numeric) &&
        expression(value.right, visible, numeric)
      );
    }
    return !numeric && ts.isElementAccessExpression(value) && readView(value, visible);
  }

  function local(list: ts.VariableDeclarationList, visible: Set<string>): boolean {
    if (!isLexicalList(list) || list.declarations.length !== 1) return false;
    const binding = list.declarations[0]!;
    if (
      !ts.isIdentifier(binding.name) ||
      binding.exclamationToken ||
      !binding.initializer ||
      (binding.type && binding.type.kind !== ts.SyntaxKind.NumberKeyword) ||
      !expression(binding.initializer, visible)
    )
      return false;
    const name = binding.name.text;
    const constant = isConstList(list);
    if (
      !usableName(name) ||
      name === declaration ||
      views.has(name) ||
      visible.has(name) ||
      (values.has(name) && constants.has(name) !== constant)
    )
      return false;
    visible.add(name);
    // Disjoint blocks may reuse one spelling. They share the conservative Number
    // fact, so all initializers and writes for that spelling have to agree.
    const writes = values.get(name) ?? [];
    writes.push(binding.initializer);
    values.set(name, writes);
    if (binding.type) required.add(name);
    if (constant) constants.add(name);
    return true;
  }

  function update(value: ts.Expression, visible: Set<string>, counter?: string): boolean {
    if (ts.isBinaryExpression(value) && KERNEL_ASSIGNMENTS.has(value.operatorToken.kind)) {
      if (!expression(value.right, visible)) return false;
      if (ts.isElementAccessExpression(value.left))
        return (
          counter === undefined &&
          value.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          readView(value.left, visible)
        );
      if (!ts.isIdentifier(value.left)) return false;
      const name = value.left.text;
      if (!visible.has(name) || constants.has(name) || (counter !== undefined && name !== counter))
        return false;
      values.get(name)!.push(value.right);
      return true;
    }
    if (!ts.isPrefixUnaryExpression(value) && !ts.isPostfixUnaryExpression(value)) return false;
    const name = ts.isIdentifier(value.operand) && value.operand.text;
    return (
      !!name &&
      visible.has(name) &&
      !constants.has(name) &&
      (counter === undefined || name === counter) &&
      (value.operator === ts.SyntaxKind.PlusPlusToken ||
        value.operator === ts.SyntaxKind.MinusMinusToken)
    );
  }

  function statement(at: ts.Statement, visible: Set<string>): boolean {
    if (ts.isBlock(at)) {
      const block = new Set(visible);
      return at.statements.every((child) => statement(child, block));
    }
    if (ts.isVariableStatement(at))
      return !at.modifiers?.length && local(at.declarationList, visible);
    if (ts.isExpressionStatement(at)) return update(at.expression, visible);
    if (ts.isReturnStatement(at)) {
      if (!at.expression || !expression(at.expression, visible)) return false;
      returns.push(at.expression);
      return true;
    }
    if (ts.isIfStatement(at)) {
      return (
        expression(at.expression, visible) &&
        statement(at.thenStatement, new Set(visible)) &&
        (!at.elseStatement || statement(at.elseStatement, new Set(visible)))
      );
    }
    if (
      !ts.isForStatement(at) ||
      !at.initializer ||
      !isLetList(at.initializer) ||
      !at.condition ||
      !at.incrementor
    )
      return false;
    const loop = new Set(visible);
    if (!local(at.initializer, loop)) return false;
    const counter = (at.initializer.declarations[0]!.name as ts.Identifier).text;
    return (
      expression(at.condition, loop) &&
      update(at.incrementor, loop, counter) &&
      statement(at.statement, loop)
    );
  }

  if (
    !statement(body, new Set(params.filter((name) => !views.has(name)))) ||
    touched.size !== views.size
  )
    return;

  // Remove any local whose initializer or any write depends on a dynamic value.
  // The fixed point includes loop-carried dependencies and mutually updated locals.
  const numbers = new Set(values.keys());
  for (let size = -1; size !== numbers.size; ) {
    size = numbers.size;
    for (const name of numbers) {
      if (values.get(name)!.some((value) => !expression(value, numbers, true)))
        numbers.delete(name);
    }
  }
  if ([...required].some((name) => !numbers.has(name))) return;
  const numberResult = returns.every((value) => expression(value, numbers, true));
  return { name: declaration, params, views, numbers, numberResult };
}

const floatLerpIntrinsic = "__hyloF64Lerp";

function hasKernelMarker(node: ts.FunctionDeclaration, tag: string): boolean {
  return ts.getJSDocTags(node).some(({ tagName }) => tagName.text === tag);
}

function resumeFloatLoop(loop: ts.ForStatement, start: ts.Expression): ts.ForStatement {
  const f = ts.factory;
  const init = loop.initializer as ts.VariableDeclarationList;
  const binding = init.declarations[0]!;
  return f.updateForStatement(
    loop,
    f.updateVariableDeclarationList(init, [
      f.updateVariableDeclaration(binding, binding.name, undefined, binding.type, start),
    ]),
    loop.condition,
    loop.incrementor,
    loop.statement,
  );
}

function withoutParens(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

function floatBinary(node: ts.Expression, op: ts.SyntaxKind): ts.BinaryExpression | undefined {
  const inner = withoutParens(node);
  return ts.isBinaryExpression(inner) && inner.operatorToken.kind === op ? inner : undefined;
}

function floatParameterWidth(param: ts.ParameterDeclaration): number | undefined {
  const type = param.type;
  if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
  if (type.typeName.text === "Float32Array") return 32;
  if (type.typeName.text === "Float64Array") return 64;
}

function scalarNumber(node: ts.Expression, numbers: ReadonlySet<string>): boolean {
  const inner = withoutParens(node);
  if (ts.isNumericLiteral(inner)) return true;
  if (ts.isIdentifier(inner)) return numbers.has(inner.text);
  if (ts.isPrefixUnaryExpression(inner))
    return (
      (inner.operator === ts.SyntaxKind.PlusToken || inner.operator === ts.SyntaxKind.MinusToken) &&
      scalarNumber(inner.operand, numbers)
    );
  return (
    ts.isBinaryExpression(inner) &&
    /^[+*/%-]$/.test(inner.operatorToken.getText()) &&
    scalarNumber(inner.left, numbers) &&
    scalarNumber(inner.right, numbers)
  );
}

/** Keep unproved indexes and write values on the original JavaScript element operations. */
function typedFloatAccess(
  node: ts.Node,
  aliases: ReadonlyMap<string, ts.Identifier>,
  numbers: ReadonlySet<string>,
  visit: ts.Visitor,
): ts.Node | undefined {
  const f = ts.factory;
  const any = () => f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  const number = () => f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
  const alias = (expr: ts.Expression) =>
    ts.isIdentifier(expr) ? aliases.get(expr.text) : undefined;

  if (ts.isElementAccessExpression(node)) {
    const dynamic = alias(node.expression);
    if (!dynamic) return;
    if (scalarNumber(node.argumentExpression, numbers)) {
      // Typed loads remain Number-or-undefined. Their result participates in
      // the original JavaScript arithmetic without a coercion or assertion.
      return f.createAsExpression(node, any());
    }
    return f.updateElementAccessExpression(
      node,
      dynamic,
      ts.visitNode(node.argumentExpression, visit, ts.isExpression)!,
    );
  }
  if (!ts.isExpressionStatement(node)) return;
  const store = floatBinary(node.expression, ts.SyntaxKind.EqualsToken);
  if (!store || !ts.isElementAccessExpression(store.left)) return;
  const access = store.left;
  const dynamic = alias(access.expression);
  if (!dynamic) return;
  const index = access.argumentExpression;
  const value = ts.visitNode(store.right, visit, ts.isExpression)!;
  const assign = (receiver: ts.Expression, key: ts.Expression, computed: ts.Expression) =>
    f.createExpressionStatement(
      f.createAssignment(f.createElementAccessExpression(receiver, key), computed),
    );
  if (!scalarNumber(index, numbers))
    return assign(dynamic, ts.visitNode(index, visit, ts.isExpression)!, value);
  if (scalarNumber(store.right, numbers)) return assign(access.expression, index, value);

  // Evaluate the original key before the RHS and only evaluate each once.
  // In particular, an out-of-bounds read can produce undefined. The ordinary
  // store still applies JavaScript's conversion for that value.
  const at = f.createUniqueName("__hyloIndex");
  const item = f.createUniqueName("__hyloValue");
  const float = f.createUniqueName("__hyloNumber");
  const binding = (id: ts.Identifier, type: ts.TypeNode, init: ts.Expression) =>
    f.createVariableDeclaration(id, undefined, type, init);
  const declare = (list: ts.VariableDeclaration[]) =>
    f.createVariableStatement(undefined, f.createVariableDeclarationList(list, ts.NodeFlags.Const));
  return f.createBlock(
    [
      declare([binding(at, number(), index), binding(item, any(), value)]),
      f.createIfStatement(
        f.createStrictEquality(f.createTypeOfExpression(item), f.createStringLiteral("number")),
        f.createBlock(
          [declare([binding(float, number(), item)]), assign(access.expression, at, float)],
          true,
        ),
        assign(dynamic, at, item),
      ),
    ],
    true,
  );
}

function nestedFloatLerp(
  loop: ts.ForStatement,
  views: ReadonlySet<string>,
  numbers: ReadonlySet<string>,
): ts.Expression[] | undefined {
  if (
    !isLetList(loop.initializer) ||
    loop.initializer.declarations.length !== 1 ||
    !loop.condition ||
    !loop.incrementor
  )
    return;
  const binding = loop.initializer.declarations[0]!;
  if (
    !ts.isIdentifier(binding.name) ||
    !binding.initializer ||
    !ts.isNumericLiteral(binding.initializer) ||
    binding.initializer.text !== "0"
  )
    return;
  const index = binding.name.text;
  const isIndex = (node: ts.Expression) => ts.isIdentifier(node) && node.text === index;
  const number = (node: ts.Expression) =>
    ts.isNumericLiteral(node) ||
    (ts.isIdentifier(node) && numbers.has(node.text) && !isIndex(node));
  const condition = floatBinary(loop.condition, ts.SyntaxKind.LessThanToken);
  const step = loop.incrementor;
  if (
    !condition ||
    !isIndex(condition.left) ||
    !number(condition.right) ||
    (!ts.isPrefixUnaryExpression(step) && !ts.isPostfixUnaryExpression(step)) ||
    step.operator !== ts.SyntaxKind.PlusPlusToken ||
    !isIndex(step.operand)
  )
    return;

  function read(node: ts.Expression): readonly [ts.Identifier, ts.Expression] | undefined {
    const access = withoutParens(node);
    if (
      !ts.isElementAccessExpression(access) ||
      !ts.isIdentifier(access.expression) ||
      !views.has(access.expression.text)
    )
      return;
    const offset = floatBinary(access.argumentExpression, ts.SyntaxKind.PlusToken);
    if (offset && number(offset.left) && isIndex(offset.right))
      return [access.expression, offset.left];
  }

  const body =
    ts.isBlock(loop.statement) && loop.statement.statements.length === 1
      ? loop.statement.statements[0]!
      : loop.statement;
  if (!ts.isExpressionStatement(body)) return;
  const store = floatBinary(body.expression, ts.SyntaxKind.EqualsToken);
  const sum = store && floatBinary(store.right, ts.SyntaxKind.PlusToken);
  const multiply = sum && floatBinary(sum.right, ts.SyntaxKind.AsteriskToken);
  const difference = multiply && floatBinary(multiply.left, ts.SyntaxKind.MinusToken);
  if (!store || !sum || !multiply || !difference) return;
  const out = read(store.left),
    from = read(sum.left),
    to = read(difference.left),
    again = read(difference.right);
  const weight = withoutParens(multiply.right);
  if (
    !out ||
    !from ||
    !to ||
    !again ||
    from[0].text !== again[0].text ||
    from[1].kind !== again[1].kind ||
    from[1].getText() !== again[1].getText() ||
    (!ts.isNumericLiteral(weight) && (!ts.isIdentifier(weight) || isIndex(weight)))
  )
    return;
  // An unproven weight is already an initialized local under the enclosing proof.
  // Passing its value performs no conversion. Native code declines non-Numbers.
  return [...out, ...from, ...to, condition.right, weight];
}

const floatTemplates = [
  {
    entry: "__hyloF32Mask",
    source:
      "function loop(out, input, count, cutoff, high, low) { for (let i = 0; i < count; i++) out[i] = input[i] > cutoff ? high : low; }",
    width: 32,
    count: 2,
    spans: [[0], [1]],
  },
  {
    entry: "__hyloF64Affine",
    source:
      "function loop(out, input, add, count, scale) { for (let i = 0; i < count; i++) out[i] = input[i] * scale + add[i]; }",
    width: 64,
    count: 3,
    spans: [[0], [1], [2]],
  },
  {
    entry: floatLerpIntrinsic,
    source:
      "function loop(out, outOffset, from, fromOffset, to, toOffset, count, weight) { for (let i = 0; i < count; i++) out[outOffset + i] = from[fromOffset + i] + (to[toOffset + i] - from[fromOffset + i]) * weight; }",
    width: 64,
    count: 6,
    spans: [
      [0, 1],
      [2, 3],
      [4, 5],
    ],
  },
] as const;

const floatRangeGuard = "__hyloCanUseFloatArray";

// Compare bindings by their position, never by the spelling of caller parameters.
function floatShape(node: ts.Node, names: readonly string[]): unknown {
  if (ts.isIdentifier(node)) return [node.kind, names.indexOf(node.text)];
  if (ts.isNumericLiteral(node)) return [node.kind, node.text];
  if (ts.isParenthesizedExpression(node)) return floatShape(node.expression, names);
  if (ts.isBlock(node) && node.statements.length === 1)
    return floatShape(node.statements[0]!, names);
  if (ts.isVariableDeclarationList(node)) {
    if (!isLetList(node) || node.declarations.length !== 1) return null;
    const local = node.declarations[0]!;
    if (
      local.exclamationToken ||
      !local.initializer ||
      (local.type && local.type.kind !== ts.SyntaxKind.NumberKeyword)
    )
      return null;
    return [node.kind, floatShape(local.name, names), floatShape(local.initializer, names)];
  }
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    node.operator === ts.SyntaxKind.PlusPlusToken
  )
    return ["++", floatShape(node.operand, names)];
  const shape: unknown[] = [node.kind];
  ts.forEachChild(node, (child) => {
    shape.push(floatShape(child, names));
  });
  return shape;
}

const floatShapes = floatTemplates.map((template) => {
  const file = ts.createSourceFile(
    "float-template.js",
    template.source,
    ts.ScriptTarget.Latest,
    true,
  );
  const fn = file.statements[0] as ts.FunctionDeclaration;
  const loop = fn.body!.statements[0] as ts.ForStatement;
  const names = fn.parameters.map((parameter) => parameter.name.getText(file));
  return JSON.stringify(floatShape(loop, [...names, "i"]));
});

function matchFloatTemplate(fn: ts.FunctionDeclaration) {
  const body = kernelBody(fn, ts.SyntaxKind.VoidKeyword);
  if (!body || !kernelInStrictFile(fn.getSourceFile()) || body.statements.length !== 1) return;
  const loop = body.statements[0]!;
  if (!ts.isForStatement(loop) || !isLetList(loop.initializer)) return;
  const binding = loop.initializer.declarations[0]?.name;
  if (!binding || !ts.isIdentifier(binding)) return;
  const args: ts.Identifier[] = [];
  for (const param of fn.parameters) {
    if (
      !ts.isIdentifier(param.name) ||
      param.dotDotDotToken ||
      param.questionToken ||
      param.initializer ||
      param.modifiers?.length
    )
      return;
    args.push(param.name);
  }
  const names = [...args.map(({ text }) => text), binding.text];
  if (new Set(names).size !== names.length) return;
  const shape = JSON.stringify(floatShape(loop, names));
  const template = floatTemplates[floatShapes.indexOf(shape)];
  if (!template) return;
  return { template, args, body, loop };
}

function usesFloatIntrinsic(node: ts.Node, names: ReadonlySet<string>): boolean {
  return (
    ((ts.isIdentifier(node) || ts.isStringLiteral(node)) && names.has(node.text)) ||
    !!ts.forEachChild(node, (child) => usesFloatIntrinsic(child, names) || undefined)
  );
}

/** Compile only opted-in loop templates, retaining original JavaScript for every decline. */
export function floatHermesPasses(
  {
    simd,
    typedFloatArrays,
  }: {
    simd: boolean;
    typedFloatArrays: boolean;
  },
  slotFor: (source: string) => string,
): { typed: Pass; dispatch: Pass } {
  const slots = new Map<number, string>();
  const nativeNames = new Set<string>([
    floatRangeGuard,
    ...floatTemplates.map(({ entry }) => entry),
  ]);
  const f = ts.factory;
  const number = () => f.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);
  const any = () => f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  const zero = () => f.createNumericLiteral(0);
  const voidType = () => f.createKeywordTypeNode(ts.SyntaxKind.VoidKeyword);
  const isFunction = (expr: ts.Expression) =>
    f.createStrictEquality(f.createTypeOfExpression(expr), f.createStringLiteral("function"));
  type Match = NonNullable<ReturnType<typeof matchFloatTemplate>>;

  function specialize(
    { args, loop, template }: Match,
    context: ts.TransformationContext,
  ): ts.FunctionExpression {
    const inputs = args.map(() => f.createUniqueName("__hyloArg"));
    const views: ReadonlySet<number> = new Set(template.spans.map(([position]) => position));
    const type = f.createTypeReferenceNode(`Float${template.width}Array`);
    const scalars = args.map((arg, i) =>
      f.createVariableDeclaration(arg, undefined, views.has(i) ? type : number(), inputs[i]),
    );
    const annotate: ts.Visitor = (node) => {
      if (ts.isVariableDeclaration(node))
        return f.updateVariableDeclaration(node, node.name, undefined, number(), node.initializer);
      // The native range guards prove every read is in bounds. This narrows
      // the typed frontend's number-or-undefined result while preserving its float load.
      if (
        ts.isElementAccessExpression(node) &&
        !(
          ts.isBinaryExpression(node.parent) &&
          node.parent.left === node &&
          node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
        )
      )
        return f.createBinaryExpression(node, ts.SyntaxKind.QuestionQuestionToken, zero());
      return ts.visitEachChild(node, annotate, context);
    };
    const body = f.createBlock(
      [
        f.createExpressionStatement(f.createStringLiteral("use strict")),
        f.createVariableStatement(
          undefined,
          f.createVariableDeclarationList(scalars, ts.NodeFlags.Let),
        ),
        ts.visitNode(loop, annotate, ts.isForStatement)!,
      ],
      true,
    );
    return f.createFunctionExpression(
      undefined,
      undefined,
      undefined,
      undefined,
      inputs.map((arg) =>
        f.createParameterDeclaration(undefined, undefined, arg, undefined, any()),
      ),
      voidType(),
      body,
    );
  }

  const typed: Pass = {
    name: "hermes-typed-float",
    transformer: (artifact) => (context) => (file) => {
      const statements: ts.Statement[] = [];
      if (
        !typedFloatArrays ||
        artifact.program.getSyntacticDiagnostics(file).length ||
        usesFloatIntrinsic(file, nativeNames)
      )
        return f.updateSourceFile(file, statements);
      for (const node of file.statements) {
        if (
          !ts.isFunctionDeclaration(node) ||
          artifact.noTransformNodes.has(node) ||
          !hasKernelMarker(node, "hyloTypedFloat")
        )
          continue;
        const match = matchFloatTemplate(node);
        if (!match) continue;
        const key = slotFor(node.getText(file));
        if (usesFloatIntrinsic(file, new Set([key]))) continue;
        slots.set(node.pos, key);
        const globals = f.createUniqueName("__hyloGlobals");
        const slot = f.createIdentifier(key);
        // Install before app code and keep the guarded typed function read-only.
        // Identical functions in two modules share one slot.
        const install = f.createExpressionStatement(
          f.createCallExpression(
            f.createPropertyAccessExpression(
              f.createPropertyAccessExpression(globals, "Object"),
              "defineProperty",
            ),
            undefined,
            [
              globals,
              f.createStringLiteral(key),
              f.createObjectLiteralExpression([
                f.createPropertyAssignment("value", specialize(match, context)),
              ]),
            ],
          ),
        );
        const scope = f.createArrowFunction(
          undefined,
          undefined,
          [],
          undefined,
          undefined,
          f.createBlock(
            [
              f.createVariableStatement(
                undefined,
                f.createVariableDeclarationList(
                  [
                    f.createVariableDeclaration(
                      globals,
                      undefined,
                      any(),
                      f.createIdentifier("globalThis"),
                    ),
                  ],
                  ts.NodeFlags.Const,
                ),
              ),
              f.createIfStatement(
                f.createPrefixUnaryExpression(ts.SyntaxKind.ExclamationToken, isFunction(slot)),
                install,
              ),
            ],
            true,
          ),
        );
        statements.push(
          f.createExpressionStatement(
            f.createCallExpression(f.createParenthesizedExpression(scope), undefined, []),
          ),
        );
        recordDecision(artifact, {
          optimization: typed.name,
          status: "applied",
          site: siteOf(node),
          reason: "isolated float-array template with checked spans",
        });
      }
      return f.updateSourceFile(file, statements);
    },
  };

  function typedCall(match: Match, key: string, start: ts.Identifier | undefined): ts.Statement {
    const entry = f.createIdentifier(key);
    const range = f.createIdentifier(floatRangeGuard);
    const { template, args } = match;
    const count = args[template.count]!;
    const width = f.createNumericLiteral(template.width);
    const viewIndices: ReadonlySet<number> = new Set(template.spans.map(([position]) => position));
    const checks: ts.Expression[] = [isFunction(entry), isFunction(range)];
    if (start) checks.push(f.createStrictEquality(start, zero()));
    for (const [i, arg] of args.entries()) {
      if (!viewIndices.has(i))
        checks.push(
          f.createStrictEquality(f.createTypeOfExpression(arg), f.createStringLiteral("number")),
        );
    }
    for (const span of template.spans) {
      const [position, offset] = span as readonly [number, number?];
      const arg = args[position]!;
      checks.push(
        f.createCallExpression(range, undefined, [
          arg,
          width,
          offset === undefined ? zero() : args[offset]!,
          count,
        ]),
      );
    }
    return f.createIfStatement(
      checks.reduce((left, right) => f.createLogicalAnd(left, right)),
      f.createBlock(
        [
          f.createExpressionStatement(f.createCallExpression(entry, undefined, args)),
          f.createReturnStatement(),
        ],
        true,
      ),
    );
  }

  const dispatch: Pass = {
    name: "hermes-array-simd",
    transformer: (artifact) => () => (file) => {
      if (
        artifact.optimizationRound !== 1 ||
        artifact.program.getSyntacticDiagnostics(file).length ||
        usesFloatIntrinsic(file, nativeNames)
      )
        return file;
      return f.updateSourceFile(
        file,
        file.statements.map((node) => {
          if (!ts.isFunctionDeclaration(node) || artifact.noTransformNodes.has(node)) return node;
          const useSimd = simd && hasKernelMarker(node, "hyloSimd");
          const key = slots.get(node.pos);
          if (!useSimd && !key) return node;
          const match = matchFloatTemplate(node);
          if (!match) return node;
          const { args, body, template } = match;
          let { loop } = match;
          const statements: ts.Statement[] = [];
          let start: ts.Identifier | undefined;
          if (useSimd) {
            const entry = f.createIdentifier(template.entry);
            const call = f.createCallExpression(entry, undefined, args);
            if (template.width === 32) {
              statements.push(
                f.createIfStatement(
                  f.createLogicalAnd(
                    isFunction(entry),
                    f.createStrictEquality(call, f.createTrue()),
                  ),
                  f.createReturnStatement(),
                ),
              );
            } else {
              start = f.createUniqueName("__hyloResume");
              statements.push(
                f.createVariableStatement(
                  undefined,
                  f.createVariableDeclarationList(
                    [
                      f.createVariableDeclaration(
                        start,
                        undefined,
                        undefined,
                        f.createConditionalExpression(
                          isFunction(entry),
                          undefined,
                          call,
                          undefined,
                          zero(),
                        ),
                      ),
                    ],
                    ts.NodeFlags.Const,
                  ),
                ),
              );
              loop = resumeFloatLoop(loop, start);
            }
          }
          if (key) statements.push(typedCall(match, key, start));
          recordDecision(artifact, {
            optimization: useSimd ? dispatch.name : typed.name,
            status: "applied",
            site: siteOf(node),
            reason: "guarded array dispatch with original JavaScript fallback",
          });
          return f.updateFunctionDeclaration(
            node,
            node.modifiers,
            node.asteriskToken,
            node.name,
            node.typeParameters,
            node.parameters,
            node.type,
            f.updateBlock(body, [...statements, loop]),
          );
        }),
      );
    },
  };
  return { typed, dispatch };
}
