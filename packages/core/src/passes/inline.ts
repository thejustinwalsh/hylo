import * as ts from "typescript";
import { relative } from "node:path";
import type { Artifact } from "../artifact.ts";
import type { Pass } from "../pass.ts";
import { recordDecision, siteOf } from "../artifact.ts";
import { isProvablyPure } from "../analysis/purity.ts";
import { ProofBuilder } from "../analysis/proof.ts";
import { isInsideNoTransform, isNoTransformRoot } from "../analysis/no-transform.ts";
import { buildCandidateIndex } from "../analysis/candidates.ts";
import { callProfitability, rankByProfitability } from "../analysis/profitability.ts";

// Inlining (spec 11.4), the supporting pass that removes call overhead and exposes
// the headline analyses to straight-line code. Kept deliberately small and sound:
// we inline a call to a function whose body is a single `return <expr>`, where
// `expr` is provably pure and references only the parameters, and whose arguments
// are all provably pure. Those constraints rule out, by construction, every hard
// case at once: no `this`/`arguments`, no recursion (expr cannot name the
// function), no free variables that might not be in scope at the call site, and no
// double-evaluation hazard (pure arguments are safe to substitute more than once).
// This covers the small hot math helper, which is the point.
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

function isInlinePureExpression(
  node: ts.Expression,
  checker: ts.TypeChecker,
  localObjects: ReadonlyMap<ts.Symbol, ReadonlyMap<string, ts.Expression>>,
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
  return isProvablyPure(next ?? node, checker);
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

function callIsWholeIfCondition(node: ts.CallExpression): boolean {
  return ts.isIfStatement(node.parent) && node.parent.expression === node;
}

function callSupportsStatementPrefixTemps(node: ts.CallExpression): boolean {
  const parent = node.parent;
  if (ts.isReturnStatement(parent) && parent.expression === node) return true;
  if (ts.isExpressionStatement(parent) && parent.expression === node) return true;
  if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
    const list = parent.parent;
    const statement = list.parent;
    return (
      ts.isVariableDeclarationList(list) &&
      list.declarations.length === 1 &&
      ts.isVariableStatement(statement) &&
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
      if (
        ts.isVariableDeclarationList(node.parent) &&
        (node.parent.flags & ts.NodeFlags.BlockScoped) === 0
      ) {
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
    if (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword) {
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
        if (parameterWrite(node.parent, node)) safe = false;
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
    if ((list.flags & ts.NodeFlags.Const) === 0 || list.declarations.length !== 1) {
      return undefined;
    }
    const decl = list.declarations[0]!;
    if (!ts.isIdentifier(decl.name) || !decl.initializer) return undefined;
    if (!isProvablyPure(decl.initializer, checker)) return undefined;
    const symbol = checker.getSymbolAtLocation(decl.name);
    if (!symbol) return undefined;
    localSymbols.add(symbol);
    localInits.push({ symbol, initializer: decl.initializer });
    const fields = objectLiteralFields(decl.initializer);
    if (fields) localObjects.set(symbol, fields);
  }

  if (!returnExpression || !isInlinePureExpression(returnExpression, checker, localObjects)) {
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
          if (node.questionDotToken) {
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
          } else {
            const pureArguments = node.arguments.every((a) => isProvablyPure(a, checker));
            const singleUseImpureArgument =
              target.shape === "single-return" &&
              target.paramSymbols.length === 1 &&
              target.paramUseCounts[0] === 1;
            const statementTemps =
              target.shape !== "void-body" && !pureArguments && callIsWholeIfCondition(node);
            const statementPrefix =
              target.shape !== "void-body" &&
              !pureArguments &&
              callSupportsStatementPrefixTemps(node);
            if (!pureArguments && !singleUseImpureArgument && !statementTemps && !statementPrefix) {
              blocking = "an argument is not provably pure (inlining could double-evaluate it)";
            }
          }

          if (target && blocking === undefined) {
            const pureArguments = node.arguments.every((a) => isProvablyPure(a, checker));
            const singleUseImpureArgument =
              target.shape === "single-return" &&
              target.paramSymbols.length === 1 &&
              target.paramUseCounts[0] === 1;
            const argumentMode = pureArguments
              ? "pure"
              : singleUseImpureArgument
                ? "single-use"
                : callIsWholeIfCondition(node)
                  ? "if-condition-temps"
                  : "statement-prefix";
            applyMap.set(node, { target, argumentMode });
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
                  argumentMode === "pure"
                    ? "pure-arguments"
                    : argumentMode === "single-use"
                      ? "single-use-argument"
                      : argumentMode === "if-condition-temps"
                        ? "if-condition-temporaries"
                        : "statement-prefix-temporaries",
                  argumentMode === "pure"
                    ? "every argument is provably pure"
                    : argumentMode === "single-use"
                      ? "one impure argument is evaluated exactly once at the substitution site"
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
          if (field) return ts.visitNode(field, substitute, ts.isExpression)!;
        }
        if (ts.isIdentifier(n)) {
          const s = checker.getSymbolAtLocation(n);
          const value = s ? valuesBySymbol.get(s) : undefined;
          if (value) return value;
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
        if (isProvablyPure(argument, checker)) {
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
        const target = applyMap.get(call)!.target;
        const valuesBySymbol = new Map<ts.Symbol, ts.Expression>();
        target.paramSymbols.forEach((p, i) => valuesBySymbol.set(p, call.arguments[i]!));
        const foreign = target.bodyStatements![0]?.getSourceFile() !== sourceFile;
        const substitute: ts.Visitor = (n) => {
          if (ts.isIdentifier(n)) {
            const s = checker.getSymbolAtLocation(n);
            const value = s ? valuesBySymbol.get(s) : undefined;
            if (value) return value;
          }
          const next = ts.visitEachChild(n, substitute, context);
          return foreign ? detached(next) : next;
        };
        return factory.createBlock(
          target.bodyStatements!.map((stmt) => ts.visitNode(stmt, substitute, ts.isStatement)!),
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
