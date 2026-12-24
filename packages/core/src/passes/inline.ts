import * as ts from "typescript";
import { relative } from "node:path";
import type { Artifact } from "../artifact.ts";
import type { Pass } from "../pass.ts";
import { recordDecision, siteOf } from "../artifact.ts";
import { hasOnlyImplicitEffects, isDuplicable, isProvablyPure } from "../analysis/purity.ts";
import {
  isAssignmentTarget,
  unchangedSince,
  valueSymbol,
  writtenSymbols,
} from "../analysis/references.ts";
import {
  isConstList,
  isInitializedRead,
  isLexicalList,
  isPlainPrimitive,
  isReadableThis,
} from "../analysis/evidence.ts";
import { ProofBuilder } from "../analysis/proof.ts";
import { isInsideNoTransform, isNoTransformRoot } from "../analysis/no-transform.ts";
import { buildCandidateIndex } from "../analysis/candidates.ts";
import { callProfitability, rankByProfitability } from "../analysis/profitability.ts";

// Inlining (spec 11.4), the supporting pass that removes call overhead and exposes
// the headline analyses to straight-line code. Kept deliberately small and sound:
// we inline a call to a function whose body is a single `return <expr>`, where
// `expr` references only the parameters and writes out no call or assignment.
// Those constraints rule out, by construction: `this`/`arguments`, recursion
// (expr cannot name the function), and free variables that might not be in scope
// at the call site. This covers the small hot math helper, which is the point.
//
// The body may still read a getter, convert an operand through `valueOf`, or
// throw: a declared type does not rule that out. So the body is evaluated where
// the call stood, once, as written. What must then hold is the order a call
// gives: every argument is evaluated once, left to right, before the body. An
// argument is written into the body only when that keeps this order:
//   - a literal or a binding nothing assigns reads the same anywhere;
//   - any other argument must be used exactly once, never conditionally, in
//     parameter order, with nothing but effect-free code before it;
//   - otherwise it is evaluated into a temporary before the statement.
//
// Subject to the 9.1 carve-outs: inlining changes `Function.prototype.toString` and
// stack-trace frames, which are declared out of contract.

interface InlinableFunction {
  readonly paramSymbols: ts.Symbol[];
  readonly paramUseCounts: readonly number[];
  readonly localInits: readonly {
    readonly symbol: ts.Symbol;
    readonly initializer: ts.Expression;
  }[];
  readonly returnExpression?: ts.Expression;
  readonly bodyStatements?: readonly ts.Statement[];
  readonly shape: "single-return" | "pure-const-prefix" | "void-body";
}

interface InlineApplyPlan {
  readonly target: InlinableFunction;
  readonly argumentMode: "pure" | "single-use" | "if-condition-temps" | "statement-prefix";
  /** By argument: is it evaluated once into a temporary before the statement? */
  readonly hoisted: readonly boolean[];
}

/** How often inlining writes out each argument, and whether a copy would be unsound. */
interface ArgumentUses {
  /** By parameter: uses of the whole argument. */
  readonly whole: readonly number[];
  /** By parameter: does one use sit where it may not be evaluated? */
  readonly conditional: readonly boolean[];
  /** By parameter: is a field of an object literal argument written out more than once? */
  readonly repeatedField: readonly boolean[];
  /** A local of the callee that creates a value would be written out more than once. */
  readonly repeatedLocal: boolean;
}

function moduleId(fileName: string): string {
  const rel = relative(process.cwd(), fileName).replace(/\\/g, "/");
  return rel.startsWith("..") ? fileName.replace(/\\/g, "/") : rel;
}

function projectSourceInGraph(decl: ts.FunctionDeclaration, artifact: Artifact): boolean {
  const sourceFile = decl.getSourceFile();
  if (sourceFile.isDeclarationFile) return false;
  if (sourceFile.fileName.includes("/node_modules/")) return false;
  return artifact.moduleGraph.modules.includes(moduleId(sourceFile.fileName));
}

function resolveCallTarget(
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  artifact: Artifact,
): { symbol: ts.Symbol; declaration: ts.FunctionDeclaration } | undefined {
  const targetSymbol =
    (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
  const decl = targetSymbol.valueDeclaration;
  if (!decl || !ts.isFunctionDeclaration(decl)) return undefined;
  if (!projectSourceInGraph(decl, artifact)) return undefined;
  // The name must always mean this one body: JavaScript allows a second
  // declaration of the same name and an assignment to it.
  if (targetSymbol.declarations?.length !== 1) return undefined;
  if (writtenSymbols(decl.getSourceFile(), checker).has(targetSymbol)) return undefined;
  return { symbol: targetSymbol, declaration: decl };
}

function staticPropertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function objectLiteralFields(node: ts.Expression): ReadonlyMap<string, ts.Expression> | undefined {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const fields = new Map<string, ts.Expression>();
  for (const property of node.properties) {
    if (ts.isPropertyAssignment(property)) {
      const name = staticPropertyName(property.name);
      if (!name) return undefined;
      fields.set(name, property.initializer);
      continue;
    }
    if (ts.isShorthandPropertyAssignment(property)) {
      fields.set(property.name.text, property.name);
      continue;
    }
    return undefined;
  }
  return fields;
}

function localObjectFieldRead(
  node: ts.PropertyAccessExpression,
  checker: ts.TypeChecker,
  localObjects: ReadonlyMap<ts.Symbol, ReadonlyMap<string, ts.Expression>>,
): ts.Expression | undefined {
  if (!ts.isIdentifier(node.expression)) return undefined;
  const symbol = checker.getSymbolAtLocation(node.expression);
  const fields = symbol ? localObjects.get(symbol) : undefined;
  return fields?.get(node.name.text);
}

/** Does the body write out no call or assignment, once its local object reads are folded? */
function isInlinePureExpression(
  node: ts.Expression,
  checker: ts.TypeChecker,
  localObjects: ReadonlyMap<ts.Symbol, ReadonlyMap<string, ts.Expression>>,
  given?: ReadonlySet<ts.Symbol>,
): boolean {
  const visit: ts.Visitor = (current) => {
    if (ts.isPropertyAccessExpression(current)) {
      const field = localObjectFieldRead(current, checker, localObjects);
      if (field) {
        return field;
      }
    }
    return ts.visitEachChild(current, visit, undefined);
  };
  const next = ts.visitNode(node, visit, ts.isExpression);
  // With locals in front, the body is rebuilt from their initializers in a new
  // order, so nothing in it may have even an implicit effect.
  return given === undefined
    ? hasOnlyImplicitEffects(next ?? node)
    : isProvablyPure(next ?? node, checker, given);
}

/**
 * Copy a node without its position. The printer reads literals and comments
 * from the file being emitted, so a node of another file must not keep its
 * offsets: they would select unrelated text there.
 */
function detached<T extends ts.Node>(node: T): T {
  if (node.pos < 0) return node;
  // `cloneNode` is public at run time but missing from the declarations.
  const { cloneNode } = ts.factory as unknown as { cloneNode<N extends ts.Node>(node: N): N };
  const copy = cloneNode(node);
  return ts.setTextRange(copy, { pos: -1, end: -1 });
}

function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isFunctionDeclaration(parent) && parent.name === node)
  );
}

function isPropertyNameReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isShorthandPropertyAssignment(parent) && parent.name === node)
  );
}

function parameterWrite(parent: ts.Node, node: ts.Identifier): boolean {
  return (
    (ts.isBinaryExpression(parent) &&
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
    ((ts.isPostfixUnaryExpression(parent) || ts.isPrefixUnaryExpression(parent)) &&
      parent.operand === node &&
      (parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken))
  );
}

function referenceSymbol(node: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | undefined {
  if (isDeclarationName(node) || isPropertyNameReference(node)) return undefined;
  return checker.getSymbolAtLocation(node);
}

function countParamUses(
  node: ts.Node,
  paramSymbols: readonly ts.Symbol[],
  checker: ts.TypeChecker,
): readonly number[] {
  const counts = paramSymbols.map(() => 0);
  const visit = (current: ts.Node): void => {
    if (ts.isIdentifier(current)) {
      const symbol = referenceSymbol(current, checker);
      const index = symbol ? paramSymbols.indexOf(symbol) : -1;
      if (index >= 0) counts[index] = counts[index]! + 1;
      return;
    }
    current.forEachChild(visit);
  };
  visit(node);
  return counts;
}

function bindsLater(node: ts.Node): boolean {
  return (
    node.kind === ts.SyntaxKind.ThisKeyword ||
    node.kind === ts.SyntaxKind.SuperKeyword ||
    ts.isMetaProperty(node) ||
    ts.isFunctionLike(node) ||
    ts.isClassLike(node) ||
    (ts.forEachChild(node, bindsLater) ?? false)
  );
}

function unwrapped(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isSatisfiesExpression(current)
  )
    current = current.expression;
  return current;
}

/**
 * `f(x)()` calls its result with no receiver, and `delete f(x)` deletes
 * nothing. An inlined `(x.m)()` or `delete (x.m)` would use `x`.
 */
function resultIsUsedAsReference(node: ts.CallExpression): boolean {
  let current: ts.Node = node;
  while (
    ts.isParenthesizedExpression(current.parent) ||
    ts.isAsExpression(current.parent) ||
    ts.isNonNullExpression(current.parent) ||
    ts.isTypeAssertionExpression(current.parent) ||
    ts.isSatisfiesExpression(current.parent)
  )
    current = current.parent;
  const parent = current.parent;
  return (
    (ts.isCallExpression(parent) && parent.expression === current) ||
    (ts.isTaggedTemplateExpression(parent) && parent.tag === current) ||
    ts.isDeleteExpression(parent)
  );
}

/** Would an argument written into the callee's block read one of the block's own locals? */
function argumentNamesCollide(
  args: readonly ts.Expression[],
  body: readonly ts.Statement[],
): boolean {
  const declared = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isDeclarationName(node)) declared.add(node.text);
    node.forEachChild(collect);
  };
  body.forEach(collect);
  if (declared.size === 0) return false;
  const reads = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && declared.has(node.text)) || (ts.forEachChild(node, reads) ?? false);
  return args.some(reads);
}

function hasUseStrict(statements: readonly ts.Statement[]): boolean {
  for (const statement of statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    if (statement.expression.text === "use strict") return true;
  }
  return false;
}

/**
 * Does `node` run as strict code? A module and a class body always do. Strict
 * and sloppy code differ in what a failed assignment and a plain call do, so a
 * body may only move between two places of the same kind.
 */
function isStrictCode(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node; current; current = current.parent) {
    if (ts.isClassLike(current)) return true;
    if (ts.isSourceFile(current)) {
      return ts.isExternalModule(current) || hasUseStrict(current.statements);
    }
    if (ts.isFunctionLike(current)) {
      const body = (current as ts.FunctionLikeDeclaration).body;
      if (body && ts.isBlock(body) && hasUseStrict(body.statements)) return true;
    }
  }
  return false;
}

function enclosingStatement(node: ts.Node): ts.Statement | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current && !ts.isStatement(current)) current = current.parent;
  return current;
}

/**
 * A value that reads the same wherever it is written: a literal, or a binding
 * of this file that nothing assigns and that is initialized before the call.
 * An import can change under its exporter, and a later `let` throws when read.
 */
function isStableArgument(
  node: ts.Expression,
  checker: ts.TypeChecker,
  written: ReadonlySet<ts.Symbol>,
): boolean {
  const value = unwrapped(node);
  if (
    ts.isNumericLiteral(value) ||
    ts.isStringLiteral(value) ||
    ts.isBigIntLiteral(value) ||
    ts.isNoSubstitutionTemplateLiteral(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (value.kind === ts.SyntaxKind.ThisKeyword) return isReadableThis(value);
  if (ts.isPrefixUnaryExpression(value) && ts.isNumericLiteral(value.operand)) {
    return (
      value.operator === ts.SyntaxKind.MinusToken || value.operator === ts.SyntaxKind.PlusToken
    );
  }
  if (!ts.isIdentifier(value)) return false;
  const symbol = checker.getSymbolAtLocation(value);
  return symbol !== undefined && !written.has(symbol) && isInitializedRead(value, checker);
}

/**
 * May each argument that `ordered` marks be written into the body in place of
 * its parameter? Walk the body in evaluation order. Each marked parameter must
 * be met exactly once, in parameter order, on a path that always runs, and
 * before anything that could run user code or throw.
 */
function keepsArgumentOrder(
  body: ts.Expression,
  params: readonly ts.Symbol[],
  ordered: readonly boolean[],
  checker: ts.TypeChecker,
): boolean {
  let ok = true;
  let last = -1;
  let effect = false;
  const seen = params.map(() => 0);
  const use = (symbol: ts.Symbol | undefined, conditional: boolean): void => {
    const index = symbol ? params.indexOf(symbol) : -1;
    if (index < 0 || !ordered[index]) return;
    seen[index] = seen[index]! + 1;
    if (conditional || effect || index < last || seen[index]! > 1) ok = false;
    last = index;
  };
  const visit = (expression: ts.Expression, conditional: boolean): void => {
    if (!ok) return;
    const node = unwrapped(expression);
    if (ts.isIdentifier(node)) {
      use(checker.getSymbolAtLocation(node), conditional);
      return;
    }
    if (
      ts.isNumericLiteral(node) ||
      ts.isStringLiteral(node) ||
      ts.isBigIntLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isRegularExpressionLiteral(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword
    ) {
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      visit(node.expression, conditional);
      // The read can run a getter or throw on null.
      effect = true;
      return;
    }
    if (ts.isPrefixUnaryExpression(node)) {
      visit(node.operand, conditional);
      if (
        node.operator !== ts.SyntaxKind.ExclamationToken &&
        !isPlainPrimitive(node.operand, checker)
      )
        effect = true;
      return;
    }
    if (ts.isConditionalExpression(node)) {
      visit(node.condition, conditional);
      visit(node.whenTrue, true);
      visit(node.whenFalse, true);
      return;
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      const shortCircuit =
        operator === ts.SyntaxKind.AmpersandAmpersandToken ||
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken;
      visit(node.left, conditional);
      visit(node.right, conditional || shortCircuit);
      const quiet =
        shortCircuit ||
        operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        operator === ts.SyntaxKind.ExclamationEqualsEqualsToken;
      if (
        !quiet &&
        !(isPlainPrimitive(node.left, checker) && isPlainPrimitive(node.right, checker))
      ) {
        effect = true;
      }
      return;
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) visit(element, conditional);
      return;
    }
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property)) visit(property.initializer, conditional);
        else if (ts.isShorthandPropertyAssignment(property)) {
          use(valueSymbol(property.name, checker), conditional);
        } else ok = false;
      }
      return;
    }
    ok = false;
  };
  visit(body, false);
  return ok && ordered.every((marked, index) => !marked || seen[index] === 1);
}

/** Count how the inlined expression would use each argument of this call. */
function argumentUses(
  target: InlinableFunction,
  args: readonly ts.Expression[],
  checker: ts.TypeChecker,
): ArgumentUses {
  const params = target.paramSymbols;
  const locals = target.localInits;
  // The locals were proved pure for parameters that hold plain primitives.
  const given = new Set(params);
  const whole = new Map<ts.Symbol, number>();
  const fields = new Map<ts.Symbol, Map<string, number>>();
  const conditional = params.map(() => false);
  const valueOf = (symbol: ts.Symbol): ts.Expression | undefined => {
    const param = params.indexOf(symbol);
    if (param >= 0) return args[param];
    return locals.find((local) => local.symbol === symbol)?.initializer;
  };
  const count = (node: ts.Node, times: number, maybeSkipped: boolean): void => {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const symbol = checker.getSymbolAtLocation(node.expression);
      const value = symbol ? valueOf(symbol) : undefined;
      if (symbol && value && objectLiteralFields(value)?.has(node.name.text)) {
        const byName = fields.get(symbol) ?? new Map<string, number>();
        byName.set(node.name.text, (byName.get(node.name.text) ?? 0) + times);
        fields.set(symbol, byName);
        return;
      }
    }
    if (ts.isIdentifier(node)) {
      const symbol = isPropertyNameReference(node)
        ? ts.isShorthandPropertyAssignment(node.parent)
          ? valueSymbol(node, checker)
          : undefined
        : checker.getSymbolAtLocation(node);
      if (symbol && valueOf(symbol)) {
        whole.set(symbol, (whole.get(symbol) ?? 0) + times);
        const param = params.indexOf(symbol);
        if (param >= 0 && maybeSkipped) conditional[param] = true;
      }
      return;
    }
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      count(node.left, times, maybeSkipped);
      count(node.right, times, true);
      return;
    }
    if (ts.isConditionalExpression(node)) {
      count(node.condition, times, maybeSkipped);
      count(node.whenTrue, times, true);
      count(node.whenFalse, times, true);
      return;
    }
    const skipped =
      maybeSkipped ||
      ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        node.questionDotToken !== undefined);
    node.forEachChild((child) => count(child, times, skipped || maybeSkipped));
  };

  count(target.returnExpression!, 1, false);
  let repeatedLocal = false;
  // A local reads only parameters and earlier locals, so walking them last to
  // first reaches every use of each one before it is expanded.
  for (let index = locals.length - 1; index >= 0; index--) {
    const local = locals[index]!;
    const uses = whole.get(local.symbol) ?? 0;
    if (uses > 1 && !isDuplicable(local.initializer, checker, given)) repeatedLocal = true;
    if (uses > 0) count(local.initializer, uses, true);
    const literal = objectLiteralFields(local.initializer);
    for (const [name, times] of fields.get(local.symbol) ?? []) {
      const init = literal?.get(name);
      if (!init) continue;
      if (times > 1 && !isDuplicable(init, checker, given)) repeatedLocal = true;
      count(init, times, true);
    }
  }
  return {
    whole: params.map((param) => whole.get(param) ?? 0),
    conditional,
    repeatedField: params.map((param, index) => {
      const literal = objectLiteralFields(args[index]!);
      for (const [name, times] of fields.get(param) ?? []) {
        const init = literal?.get(name);
        if (init && times > 1 && !isDuplicable(init, checker)) return true;
      }
      return false;
    }),
    repeatedLocal,
  };
}

function callIsWholeIfCondition(node: ts.CallExpression): boolean {
  return ts.isIfStatement(node.parent) && node.parent.expression === node;
}

/** The temporaries go in front of the statement, so it must stand in a statement list. */
function inStatementList(statement: ts.Statement): boolean {
  return ts.isBlock(statement.parent) || ts.isSourceFile(statement.parent);
}

function callSupportsStatementPrefixTemps(node: ts.CallExpression): boolean {
  const parent = node.parent;
  if (ts.isReturnStatement(parent) && parent.expression === node) return inStatementList(parent);
  if (ts.isExpressionStatement(parent) && parent.expression === node) {
    return inStatementList(parent);
  }
  if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
    const list = parent.parent;
    const statement = list.parent;
    return (
      isLexicalList(list) &&
      list.declarations.length === 1 &&
      ts.isVariableStatement(statement) &&
      inStatementList(statement) &&
      !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    );
  }
  return false;
}

function analyzeVoidBodyFunction(
  fn: ts.FunctionDeclaration,
  checker: ts.TypeChecker,
  paramSymbols: readonly ts.Symbol[],
  paramSet: ReadonlySet<ts.Symbol>,
): readonly ts.Statement[] | undefined {
  const body = fn.body;
  if (!body) return undefined;
  const localSymbols = new Set<ts.Symbol>();
  let safe = true;
  const collectLocals = (node: ts.Node): void => {
    if (!safe) return;
    if (node !== body && ts.isFunctionLike(node)) {
      safe = false;
      return;
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (!isLexicalList(node.parent)) {
        safe = false;
        return;
      }
      const symbol = checker.getSymbolAtLocation(node.name);
      if (!symbol) {
        safe = false;
        return;
      }
      localSymbols.add(symbol);
    }
    node.forEachChild(collectLocals);
  };
  body.forEachChild(collectLocals);
  if (!safe) return undefined;

  const validate = (node: ts.Node): void => {
    if (!safe) return;
    if (ts.isReturnStatement(node) || ts.isYieldExpression(node) || ts.isAwaitExpression(node)) {
      safe = false;
      return;
    }
    if (node !== body && ts.isFunctionLike(node)) {
      safe = false;
      return;
    }
    if (
      node.kind === ts.SyntaxKind.ThisKeyword ||
      node.kind === ts.SyntaxKind.SuperKeyword ||
      ts.isMetaProperty(node)
    ) {
      safe = false;
      return;
    }
    if (ts.isIdentifier(node)) {
      if (isDeclarationName(node) || isPropertyNameReference(node)) return;
      const symbol = checker.getSymbolAtLocation(node);
      if (!symbol) {
        safe = false;
        return;
      }
      if (paramSet.has(symbol)) {
        if (parameterWrite(node.parent, node) || isAssignmentTarget(node)) safe = false;
        return;
      }
      if (localSymbols.has(symbol)) return;
      safe = false;
      return;
    }
    node.forEachChild(validate);
  };
  body.forEachChild(validate);
  return safe ? fn.body.statements : undefined;
}

function analyzeFunction(
  fn: ts.FunctionDeclaration,
  checker: ts.TypeChecker,
): InlinableFunction | undefined {
  if (!fn.body || fn.body.statements.length === 0) return undefined;
  // A generator call runs none of its body, and an async call returns a promise.
  if (fn.asteriskToken || fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) {
    return undefined;
  }

  const paramSymbols: ts.Symbol[] = [];
  const paramSet = new Set<ts.Symbol>();
  for (const param of fn.parameters) {
    if (!ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer) {
      return undefined; // rest, default, or destructured parameter
    }
    const symbol = checker.getSymbolAtLocation(param.name);
    if (!symbol) return undefined;
    paramSymbols.push(symbol);
    paramSet.add(symbol);
  }

  const bodyStatements = analyzeVoidBodyFunction(fn, checker, paramSymbols, paramSet);
  if (bodyStatements && bodyStatements.length > 0) {
    return {
      paramSymbols,
      paramUseCounts: paramSymbols.map(() => 0),
      localInits: [],
      bodyStatements,
      shape: "void-body",
    };
  }

  const localSymbols = new Set<ts.Symbol>();
  const localInits: { symbol: ts.Symbol; initializer: ts.Expression }[] = [];
  const localObjects = new Map<ts.Symbol, ReadonlyMap<string, ts.Expression>>();
  let returnExpression: ts.Expression | undefined;

  for (let i = 0; i < fn.body.statements.length; i++) {
    const stmt = fn.body.statements[i]!;
    const isLast = i === fn.body.statements.length - 1;
    if (isLast && ts.isReturnStatement(stmt) && stmt.expression) {
      returnExpression = stmt.expression;
      break;
    }
    if (!ts.isVariableStatement(stmt)) return undefined;
    const list = stmt.declarationList;
    if (!isConstList(list) || list.declarations.length !== 1) {
      return undefined;
    }
    const decl = list.declarations[0]!;
    if (!ts.isIdentifier(decl.name) || !decl.initializer) return undefined;
    // Pure when every parameter holds a plain primitive. Each call is checked for that.
    if (!isProvablyPure(decl.initializer, checker, paramSet)) return undefined;
    const symbol = checker.getSymbolAtLocation(decl.name);
    if (!symbol) return undefined;
    localSymbols.add(symbol);
    localInits.push({ symbol, initializer: decl.initializer });
    const fields = objectLiteralFields(decl.initializer);
    if (fields) localObjects.set(symbol, fields);
  }

  if (
    !returnExpression ||
    !isInlinePureExpression(
      returnExpression,
      checker,
      localObjects,
      localInits.length > 0 ? paramSet : undefined,
    )
  ) {
    return undefined;
  }
  // `this` means something else at the call site, and a closure would read the
  // argument expression each time it runs instead of the value passed once.
  if (bindsLater(returnExpression) || localInits.some((local) => bindsLater(local.initializer))) {
    return undefined;
  }

  // Every identifier in the body must resolve to one of the parameters: no free
  // variables, so the inlined expression is valid in any caller's scope. Local
  // consts may reference parameters and earlier local consts.
  let allowed = true;
  const check = (node: ts.Node, allowLocals: Set<ts.Symbol>): void => {
    if (!allowed) return;
    if (ts.isIdentifier(node)) {
      // Skip the property name in `a.b` (it is not a variable reference).
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) return;
      if (ts.isPropertyAssignment(parent) && parent.name === node) return;
      if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) return;
      const symbol = checker.getSymbolAtLocation(node);
      if (!symbol || (!paramSet.has(symbol) && !allowLocals.has(symbol))) allowed = false;
      return;
    }
    node.forEachChild((child) => check(child, allowLocals));
  };
  const previousLocals = new Set<ts.Symbol>();
  for (const local of localInits) {
    check(local.initializer, previousLocals);
    previousLocals.add(local.symbol);
  }
  check(returnExpression, localSymbols);
  if (!allowed) return undefined;

  return {
    paramSymbols,
    paramUseCounts: countParamUses(returnExpression, paramSymbols, checker),
    localInits,
    returnExpression,
    shape: localInits.length === 0 ? "single-return" : "pure-const-prefix",
  };
}

export const inlinePass: Pass = {
  name: "inline",
  transformer: (artifact: Artifact) => (context) => (sourceFile) => {
    const checker = artifact.oracle.checker;
    const { factory } = context;
    const candidateIndex = buildCandidateIndex(sourceFile, checker);

    // Resolve and cache which functions are inlinable, keyed by their symbol.
    const inlinable = new Map<ts.Symbol, InlinableFunction | null>();
    const resolve = (symbol: ts.Symbol): InlinableFunction | undefined => {
      if (inlinable.has(symbol)) return inlinable.get(symbol) ?? undefined;
      const decl = symbol.valueDeclaration;
      const result =
        decl && ts.isFunctionDeclaration(decl) ? (analyzeFunction(decl, checker) ?? null) : null;
      inlinable.set(symbol, result);
      return result ?? undefined;
    };

    const unchanged = unchangedSince(artifact.sourceFile, sourceFile);
    const written = writtenSymbols(artifact.sourceFile, checker);
    const applyMap = new Map<ts.CallExpression, InlineApplyPlan>();
    for (const candidate of rankByProfitability(candidateIndex.calls, callProfitability)) {
      const node = candidate.node;
      if (isInsideNoTransform(node, artifact.noTransformNodes)) continue;
      if (ts.isIdentifier(node.expression)) {
        const symbol = checker.getSymbolAtLocation(node.expression);
        const callTarget = symbol ? resolveCallTarget(symbol, checker, artifact) : undefined;
        // A call to a visible project-source function is an inline candidate;
        // account for it whether it inlines or not (completeness).
        if (callTarget) {
          const target = resolve(callTarget.symbol);
          const proof = new ProofBuilder().pass(
            "enumerate",
            "call to a visible project-source function",
          );
          const profitability = callProfitability(candidate);
          let blocking: string | undefined;
          let argumentMode: InlineApplyPlan["argumentMode"] = "pure";
          let hoisted: boolean[] = [];
          const statement = enclosingStatement(node);
          if (!statement || !unchanged(statement)) {
            blocking = "an earlier pass rewrote the statement around this call";
          } else if (node.questionDotToken) {
            blocking = "optional call short-circuits";
          } else if (node.arguments.some((a) => ts.isSpreadElement(a))) {
            blocking = "spread argument";
          } else if (!target) {
            blocking =
              "callee is not an inlinable single-return, const-prefix, or void-body helper";
          } else if (isInsideNoTransform(callTarget.declaration, artifact.noTransformNodes)) {
            blocking = "callee belongs to a no-transform DSL/compiler tree";
          } else if (target.shape === "void-body" && !ts.isExpressionStatement(node.parent)) {
            blocking = "void body call result is used";
          } else if (node.arguments.length !== target.paramSymbols.length) {
            blocking = "argument count differs from the parameter count";
          } else if (isStrictCode(node) !== isStrictCode(callTarget.declaration.body!)) {
            blocking = "callee and call site differ in strict mode";
          } else if (target.shape === "void-body") {
            if (argumentNamesCollide(node.arguments, target.bodyStatements!)) {
              blocking = "an argument uses a name that the callee body declares";
            } else {
              // The body has effects between its uses of a parameter, so only a
              // value that cannot change may be written out at each use. Every
              // other argument is evaluated once, in order, before the body.
              hoisted = node.arguments.map((a) => !isStableArgument(a, checker, written));
            }
          } else if (resultIsUsedAsReference(node)) {
            blocking = "call result is called, tagged or deleted";
          } else if (target.shape === "pure-const-prefix") {
            // The locals are written out where they are used, in a new order,
            // so the body must be free of every effect. It is when each
            // argument is a plain primitive that is free of effects itself.
            const plain = node.arguments.every(
              (a) => isProvablyPure(a, checker) && isPlainPrimitive(a, checker),
            );
            if (!plain) {
              blocking = "an argument is not provably a plain number, string or boolean";
            } else if (argumentUses(target, node.arguments, checker).repeatedLocal) {
              blocking = "inlining would copy a value that the callee creates once";
            } else {
              hoisted = node.arguments.map(() => false);
            }
          } else {
            const args = node.arguments;
            const uses = argumentUses(target, args, checker);
            const pure = args.map((a) => isProvablyPure(a, checker));
            // An argument of fixed value may be written anywhere, any number
            // of times. An object literal of such values is read field by field.
            const free = args.map((a, index) => {
              if (isStableArgument(a, checker, written)) return true;
              const fields = objectLiteralFields(unwrapped(a));
              return (
                fields !== undefined &&
                !fields.has("__proto__") &&
                uses.whole[index]! <= 1 &&
                [...fields.values()].every((field) => isStableArgument(field, checker, written))
              );
            });
            // Every other argument must keep its place in the order a call
            // gives: evaluated once, after the arguments before it, and
            // before anything the body does.
            const dropped = args.map(
              (a, index) =>
                !free[index] &&
                uses.whole[index] === 0 &&
                pure[index]! &&
                objectLiteralFields(unwrapped(a)) === undefined,
            );
            const ordered = args.map((_a, index) => !free[index] && !dropped[index]);
            const inPlace =
              target.shape === "single-return" &&
              ordered.every(
                (marked, index) =>
                  !marked ||
                  (uses.whole[index] === 1 &&
                    !uses.conditional[index] &&
                    objectLiteralFields(unwrapped(args[index]!)) === undefined),
              ) &&
              keepsArgumentOrder(target.returnExpression!, target.paramSymbols, ordered, checker);
            if (uses.repeatedLocal) {
              blocking = "inlining would copy a value that the callee creates once";
            } else if (!ordered.some(Boolean)) {
              argumentMode = "pure";
              hoisted = ordered;
            } else if (inPlace) {
              argumentMode = "single-use";
              hoisted = args.map(() => false);
            } else if (callIsWholeIfCondition(node)) {
              argumentMode = "if-condition-temps";
              hoisted = ordered;
            } else if (callSupportsStatementPrefixTemps(node)) {
              argumentMode = "statement-prefix";
              hoisted = ordered;
            } else {
              blocking = pure.every(Boolean)
                ? "inlining would move an argument past code that can change it"
                : "an argument is not provably pure (inlining could double-evaluate it)";
            }
          }

          if (target && blocking === undefined) {
            const plan: InlineApplyPlan = { target, argumentMode, hoisted };
            applyMap.set(node, plan);
            recordDecision(artifact, {
              site: siteOf(node),
              optimization: "inline",
              status: "applied",
              reason:
                argumentMode === "if-condition-temps" || argumentMode === "statement-prefix"
                  ? "inlined a helper with statement-local argument temporaries"
                  : target.shape === "single-return"
                    ? "inlined a pure single-return function over its parameters"
                    : target.shape === "pure-const-prefix"
                      ? "inlined a pure const-prefix function over its parameters"
                      : "inlined a void statement body over pure arguments",
              evidence: {
                params: target.paramSymbols.length,
                shape: target.shape,
                argumentMode,
                profitability,
              },
              proof: proof
                .pass(
                  "profitability",
                  `score ${profitability.score}: ${profitability.reasons.join(", ")}`,
                )
                .pass("inlinable", target.shape)
                .pass(
                  target.shape === "void-body"
                    ? "argument-temporaries"
                    : argumentMode === "pure"
                      ? "pure-arguments"
                      : argumentMode === "single-use"
                        ? "single-use-argument"
                        : argumentMode === "if-condition-temps"
                          ? "if-condition-temporaries"
                          : "statement-prefix-temporaries",
                  target.shape === "void-body"
                    ? "arguments that can change are evaluated once before the body"
                    : argumentMode === "pure"
                      ? "every argument reads the same wherever it is written"
                      : argumentMode === "single-use"
                        ? "each argument is evaluated exactly once, in order, where its parameter stood"
                        : argumentMode === "if-condition-temps"
                          ? "impure arguments are evaluated once before the if condition"
                          : "impure arguments are evaluated once before the containing statement",
                )
                .applied(),
            });
            continue;
          }

          const reason = blocking ?? "not inlinable";
          recordDecision(artifact, {
            site: siteOf(node),
            optimization: "inline",
            status: "skipped",
            reason,
            evidence: { tier: 4, profitability },
            proof: proof
              .pass(
                "profitability",
                `score ${profitability.score}: ${profitability.reasons.join(", ")}`,
              )
              .fail("inlinable", reason)
              .blocked(reason),
          });
        }
      }
    }

    if (applyMap.size === 0) return sourceFile;

    // An argument takes the place of a name, and a name binds tighter than
    // any operator. `-1` in place of `a` in `a ** 2` would not even parse.
    const inPlaceOf = (value: ts.Expression): ts.Expression =>
      ts.isIdentifier(value) ||
      ts.isParenthesizedExpression(value) ||
      // A call or a member read is already one operand. An optional chain is
      // not: `(a?.b).c` throws where `a?.b.c` gives undefined.
      ((ts.isCallExpression(value) ||
        ts.isPropertyAccessExpression(value) ||
        ts.isElementAccessExpression(value)) &&
        !ts.isOptionalChain(value)) ||
      ts.isArrayLiteralExpression(value) ||
      ts.isNumericLiteral(value) ||
      ts.isStringLiteral(value) ||
      value.kind === ts.SyntaxKind.ThisKeyword ||
      value.kind === ts.SyntaxKind.TrueKeyword ||
      value.kind === ts.SyntaxKind.FalseKeyword ||
      value.kind === ts.SyntaxKind.NullKeyword
        ? value
        : factory.createParenthesizedExpression(value);

    const inlineExpression = (
      target: InlinableFunction,
      valuesBySymbol: Map<ts.Symbol, ts.Expression>,
    ): ts.Expression => {
      const foreign = target.returnExpression!.getSourceFile() !== sourceFile;
      const substitute: ts.Visitor = (n) => {
        if (ts.isShorthandPropertyAssignment(n)) {
          const s =
            checker.getShorthandAssignmentValueSymbol(n) ?? checker.getSymbolAtLocation(n.name);
          const value = s ? valuesBySymbol.get(s) : undefined;
          if (value) return factory.createPropertyAssignment(n.name, value);
        }
        if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
          const s = checker.getSymbolAtLocation(n.expression);
          const value = s ? valuesBySymbol.get(s) : undefined;
          const fields = value ? objectLiteralFields(value) : undefined;
          const field = fields?.get(n.name.text);
          if (field) return inPlaceOf(ts.visitNode(field, substitute, ts.isExpression)!);
        }
        if (ts.isIdentifier(n)) {
          const s = checker.getSymbolAtLocation(n);
          const value = s ? valuesBySymbol.get(s) : undefined;
          if (value) return inPlaceOf(value);
        }
        const next = ts.visitEachChild(n, substitute, context);
        return foreign ? detached(next) : next;
      };
      for (const local of target.localInits) {
        valuesBySymbol.set(
          local.symbol,
          ts.visitNode(local.initializer, substitute, ts.isExpression)!,
        );
      }
      return factory.createParenthesizedExpression(
        ts.visitNode(target.returnExpression!, substitute, ts.isExpression)!,
      );
    };

    const statementPrefixTemps = (
      call: ts.CallExpression,
      plan: InlineApplyPlan,
    ): {
      readonly statements: readonly ts.VariableStatement[];
      readonly values: Map<ts.Symbol, ts.Expression>;
    } => {
      const declarations: ts.VariableDeclaration[] = [];
      const values = new Map<ts.Symbol, ts.Expression>();
      plan.target.paramSymbols.forEach((param, index) => {
        const argument = call.arguments[index]!;
        if (!plan.hoisted[index]) {
          values.set(param, argument);
          return;
        }
        const temp = factory.createUniqueName("_hyloArg");
        declarations.push(factory.createVariableDeclaration(temp, undefined, undefined, argument));
        values.set(param, temp);
      });
      return {
        statements:
          declarations.length === 0
            ? []
            : [
                factory.createVariableStatement(
                  undefined,
                  factory.createVariableDeclarationList(declarations, ts.NodeFlags.Const),
                ),
              ],
        values,
      };
    };

    const rewriteStatementWithPrefixTemps = (
      statement: ts.Statement,
    ): readonly ts.Statement[] | undefined => {
      if (
        ts.isVariableStatement(statement) &&
        statement.declarationList.declarations.length === 1
      ) {
        const declaration = statement.declarationList.declarations[0]!;
        const call =
          declaration.initializer && ts.isCallExpression(declaration.initializer)
            ? declaration.initializer
            : undefined;
        const plan = call ? applyMap.get(call) : undefined;
        if (call && plan?.argumentMode === "statement-prefix") {
          const prefix = statementPrefixTemps(call, plan);
          const initializer = inlineExpression(plan.target, prefix.values);
          const nextDeclaration = factory.updateVariableDeclaration(
            declaration,
            declaration.name,
            declaration.exclamationToken,
            declaration.type,
            initializer,
          );
          return [
            ...prefix.statements,
            factory.updateVariableStatement(
              statement,
              statement.modifiers,
              factory.updateVariableDeclarationList(statement.declarationList, [nextDeclaration]),
            ),
          ];
        }
      }

      if (
        ts.isReturnStatement(statement) &&
        statement.expression &&
        ts.isCallExpression(statement.expression)
      ) {
        const call = statement.expression;
        const plan = applyMap.get(call);
        if (plan?.argumentMode === "statement-prefix") {
          const prefix = statementPrefixTemps(call, plan);
          return [
            ...prefix.statements,
            factory.updateReturnStatement(statement, inlineExpression(plan.target, prefix.values)),
          ];
        }
      }

      if (ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression)) {
        const call = statement.expression;
        const plan = applyMap.get(call);
        if (plan?.argumentMode === "statement-prefix") {
          const prefix = statementPrefixTemps(call, plan);
          return [
            ...prefix.statements,
            factory.updateExpressionStatement(
              statement,
              inlineExpression(plan.target, prefix.values),
            ),
          ];
        }
      }

      return undefined;
    };

    const visit: ts.Visitor = (node) => {
      if (isNoTransformRoot(node, artifact.noTransformNodes)) return node;
      if (ts.isSourceFile(node)) {
        const statements: ts.Statement[] = [];
        for (const statement of node.statements) {
          const rewritten = rewriteStatementWithPrefixTemps(statement);
          if (rewritten) {
            statements.push(...rewritten.map((next) => ts.visitEachChild(next, visit, context)));
          } else {
            statements.push(ts.visitNode(statement, visit, ts.isStatement)!);
          }
        }
        return factory.updateSourceFile(node, statements);
      }
      if (ts.isBlock(node)) {
        const statements: ts.Statement[] = [];
        for (const statement of node.statements) {
          const rewritten = rewriteStatementWithPrefixTemps(statement);
          if (rewritten) {
            statements.push(...rewritten.map((next) => ts.visitEachChild(next, visit, context)));
          } else {
            statements.push(ts.visitNode(statement, visit, ts.isStatement)!);
          }
        }
        return factory.updateBlock(node, statements);
      }
      if (
        ts.isExpressionStatement(node) &&
        ts.isCallExpression(node.expression) &&
        applyMap.get(node.expression)?.target.shape === "void-body"
      ) {
        const call = node.expression;
        const plan = applyMap.get(call)!;
        const target = plan.target;
        const prefix = statementPrefixTemps(call, plan);
        const valuesBySymbol = prefix.values;
        const foreign = target.bodyStatements![0]?.getSourceFile() !== sourceFile;
        const substitute: ts.Visitor = (n) => {
          if (ts.isShorthandPropertyAssignment(n)) {
            const s = checker.getShorthandAssignmentValueSymbol(n);
            const value = s ? valuesBySymbol.get(s) : undefined;
            if (value) return factory.createPropertyAssignment(n.name, value);
          }
          if (ts.isIdentifier(n)) {
            const s = checker.getSymbolAtLocation(n);
            const value = s ? valuesBySymbol.get(s) : undefined;
            if (value) return inPlaceOf(value);
          }
          const next = ts.visitEachChild(n, substitute, context);
          return foreign ? detached(next) : next;
        };
        return factory.createBlock(
          [
            ...prefix.statements,
            ...target.bodyStatements!.map(
              (stmt) => ts.visitNode(stmt, substitute, ts.isStatement)!,
            ),
          ],
          true,
        );
      }
      if (ts.isIfStatement(node) && ts.isCallExpression(node.expression)) {
        const call = node.expression;
        const plan = applyMap.get(call);
        if (plan?.argumentMode === "if-condition-temps") {
          const prefix = statementPrefixTemps(call, plan);
          const condition = inlineExpression(plan.target, prefix.values);
          const rewritten = factory.updateIfStatement(
            node,
            condition,
            ts.visitNode(node.thenStatement, visit, ts.isStatement)!,
            node.elseStatement
              ? ts.visitNode(node.elseStatement, visit, ts.isStatement)!
              : undefined,
          );
          return factory.createBlock([...prefix.statements, rewritten], true);
        }
      }
      if (ts.isCallExpression(node)) {
        const plan = applyMap.get(node);
        if (plan) {
          const target = plan.target;
          if (
            plan.argumentMode === "if-condition-temps" ||
            plan.argumentMode === "statement-prefix"
          ) {
            return node;
          }
          const valuesBySymbol = new Map<ts.Symbol, ts.Expression>();
          target.paramSymbols.forEach((p, i) => valuesBySymbol.set(p, node.arguments[i]!));
          if (target.shape === "void-body") return node;
          return inlineExpression(target, valuesBySymbol);
        }
      }
      return ts.visitEachChild(node, visit, context);
    };

    return ts.visitEachChild(sourceFile, visit, context);
  },
};
