import * as ts from "typescript";
import type { Artifact } from "../artifact.ts";
import type { Pass } from "../pass.ts";
import { recordDecision, siteOf } from "../artifact.ts";
import { enclosingScope, findReferences } from "../analysis/references.ts";
import { isInsideNoTransform, isNoTransformRoot } from "../analysis/no-transform.ts";
import { ProofBuilder } from "../analysis/proof.ts";

interface BufferPlan {
  readonly statement: ts.VariableStatement;
  readonly symbol: ts.Symbol;
  readonly fields: readonly string[];
  readonly fieldArrays: ReadonlyMap<string, string>;
}

interface Alias {
  readonly plan: BufferPlan;
  readonly index: ts.Expression;
}

function staticPropertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function collectNames(scope: ts.Node): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    node.forEachChild(visit);
  };
  visit(scope);
  return names;
}

function reserveName(preferred: string, used: Set<string>): string {
  let name = preferred;
  let suffix = 1;
  while (used.has(name)) name = `${preferred}_${suffix++}`;
  used.add(name);
  return name;
}

function fieldArraysFor(
  fields: readonly string[],
  scope: ts.Node,
  id: number,
): ReadonlyMap<string, string> {
  const used = collectNames(scope);
  const arrays = new Map<string, string>();
  for (const field of fields) {
    arrays.set(
      field,
      reserveName(`__hylo_cmd${id}_${field.replace(/[^A-Za-z0-9_$]/g, "_")}`, used),
    );
  }
  return arrays;
}

function arrayBufferDeclaration(
  statement: ts.Statement,
  checker: ts.TypeChecker,
): { readonly declaration: ts.VariableDeclaration; readonly symbol: ts.Symbol } | undefined {
  if (!ts.isVariableStatement(statement)) return undefined;
  const list = statement.declarationList;
  if (
    (list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) === 0 ||
    list.declarations.length !== 1
  ) {
    return undefined;
  }
  const declaration = list.declarations[0]!;
  if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return undefined;
  let initializer = declaration.initializer;
  while (
    ts.isAsExpression(initializer) ||
    ts.isSatisfiesExpression(initializer) ||
    ts.isParenthesizedExpression(initializer) ||
    ts.isNonNullExpression(initializer)
  ) {
    initializer = initializer.expression;
  }
  if (!ts.isArrayLiteralExpression(initializer) || initializer.elements.length !== 0) {
    return undefined;
  }
  const symbol = checker.getSymbolAtLocation(declaration.name);
  return symbol ? { declaration, symbol } : undefined;
}

function returnObjectFields(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
): ReadonlyMap<string, ts.Expression> | undefined {
  if (!ts.isIdentifier(call.expression)) return undefined;
  const symbol = checker.getSymbolAtLocation(call.expression);
  let declaration =
    symbol?.valueDeclaration ??
    symbol?.declarations?.find((decl): decl is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(decl),
    );
  if (!declaration) {
    const name = call.expression.text;
    const visit = (node: ts.Node): void => {
      if (declaration) return;
      if (ts.isFunctionDeclaration(node) && node.name?.text === name) declaration = node;
      node.forEachChild(visit);
    };
    visit(call.getSourceFile());
  }
  if (!declaration || !ts.isFunctionDeclaration(declaration) || !declaration.body) return undefined;
  if (declaration.body.statements.length !== 1) return undefined;
  const ret = declaration.body.statements[0]!;
  if (
    !ts.isReturnStatement(ret) ||
    !ret.expression ||
    !ts.isObjectLiteralExpression(ret.expression)
  ) {
    return undefined;
  }
  const paramNames = declaration.parameters.map((param) =>
    ts.isIdentifier(param.name) ? param.name.text : undefined,
  );
  const fields = new Map<string, ts.Expression>();
  for (const property of ret.expression.properties) {
    if (ts.isShorthandPropertyAssignment(property)) {
      const field = property.name.text;
      const paramIndex = paramNames.indexOf(property.name.text);
      if (paramIndex < 0) return undefined;
      fields.set(field, call.arguments[paramIndex]!);
      continue;
    }
    if (!ts.isPropertyAssignment(property)) return undefined;
    const field = staticPropertyName(property.name);
    if (!field) return undefined;
    if (ts.isIdentifier(property.initializer)) {
      const paramIndex = paramNames.indexOf(property.initializer.text);
      if (paramIndex >= 0) {
        fields.set(field, call.arguments[paramIndex]!);
        continue;
      }
    }
    fields.set(field, property.initializer);
  }
  return fields;
}

function pushedFields(
  argument: ts.Expression,
  checker: ts.TypeChecker,
): ReadonlyMap<string, ts.Expression> | undefined {
  if (ts.isObjectLiteralExpression(argument)) {
    const fields = new Map<string, ts.Expression>();
    for (const property of argument.properties) {
      if (ts.isShorthandPropertyAssignment(property)) {
        fields.set(property.name.text, property.name);
        continue;
      }
      if (!ts.isPropertyAssignment(property)) return undefined;
      const field = staticPropertyName(property.name);
      if (!field) return undefined;
      fields.set(field, property.initializer);
    }
    return fields;
  }
  if (ts.isCallExpression(argument)) return returnObjectFields(argument, checker);
  return undefined;
}

function classifyBuffer(
  statement: ts.VariableStatement,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
):
  | { readonly ok: true; readonly fields: readonly string[] }
  | { readonly ok: false; readonly reason: string } {
  const scope = enclosingScope(statement);
  const fields: string[] = [];
  const seen = new Set<string>();
  for (const ref of findReferences(symbol, scope, checker)) {
    const parent = ref.parent;
    if (ts.isVariableDeclaration(parent) && parent.name === ref) continue;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === ref) {
      if (parent.name.text === "length") continue;
      if (
        parent.name.text === "push" &&
        ts.isCallExpression(parent.parent) &&
        parent.parent.expression === parent
      ) {
        const arg = parent.parent.arguments[0];
        if (!arg || parent.parent.arguments.length !== 1)
          return { ok: false, reason: "push arity is not one" };
        const pushed = pushedFields(arg, checker);
        if (!pushed) return { ok: false, reason: "pushed command is not a plain object" };
        for (const field of pushed.keys()) {
          if (!seen.has(field)) {
            seen.add(field);
            fields.push(field);
          }
        }
        continue;
      }
      return { ok: false, reason: "command buffer property access is not length or push" };
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === ref) continue;
    return { ok: false, reason: "command buffer escapes through a non-buffer use" };
  }
  return fields.length > 0
    ? { ok: true, fields }
    : { ok: false, reason: "command buffer has no object pushes" };
}

export const commandBufferSroaPass: Pass = {
  name: "command-buffer-sroa",
  transformer(artifact: Artifact) {
    return (context) => {
      const checker = artifact.program.getTypeChecker();
      const plans = new Map<ts.Symbol, BufferPlan>();
      const statements = new Map<ts.Statement, BufferPlan>();
      let id = 0;
      const collect = (node: ts.Node): void => {
        if (isInsideNoTransform(node, artifact.noTransformNodes)) return;
        if (ts.isVariableStatement(node)) {
          const buffer = arrayBufferDeclaration(node, checker);
          if (buffer) {
            const classified = classifyBuffer(node, buffer.symbol, checker);
            if (classified.ok) {
              const plan: BufferPlan = {
                statement: node,
                symbol: buffer.symbol,
                fields: classified.fields,
                fieldArrays: fieldArraysFor(classified.fields, enclosingScope(node), id++),
              };
              plans.set(buffer.symbol, plan);
              statements.set(node, plan);
              recordDecision(artifact, {
                site: siteOf(node),
                optimization: "command-buffer-sroa",
                status: "applied",
                reason: "scalar-replaced a local object command buffer",
                evidence: { fields: classified.fields },
                proof: new ProofBuilder()
                  .pass("enumerate", "local empty array command buffer")
                  .pass("object-pushes", "all pushes create plain command objects")
                  .pass("consumer-loop", "uses are length/reset/push/indexed field reads")
                  .applied(),
              });
            } else {
              recordDecision(artifact, {
                site: siteOf(node),
                optimization: "command-buffer-sroa",
                status: "skipped",
                reason: classified.reason,
                proof: new ProofBuilder()
                  .pass("enumerate", "local empty array command buffer")
                  .fail("object-pushes", classified.reason)
                  .blocked(classified.reason),
              });
            }
          }
        }
        node.forEachChild(collect);
      };
      return (sourceFile) => {
        collect(sourceFile);
        if (plans.size === 0) return sourceFile;
        const { factory } = context;

        const arrayFor = (plan: BufferPlan, field: string): ts.Identifier =>
          factory.createIdentifier(plan.fieldArrays.get(field)!);

        const rewriteExpr = (node: ts.Node, aliases: Map<ts.Symbol, Alias>): ts.Node => {
          if (isNoTransformRoot(node, artifact.noTransformNodes)) return node;
          if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
            const aliasSymbol = checker.getSymbolAtLocation(node.expression);
            const alias = aliasSymbol ? aliases.get(aliasSymbol) : undefined;
            if (alias && alias.plan.fieldArrays.has(node.name.text)) {
              return factory.createElementAccessExpression(
                arrayFor(alias.plan, node.name.text),
                alias.index,
              );
            }
            const bufferSymbol = checker.getSymbolAtLocation(node.expression);
            const plan = bufferSymbol ? plans.get(bufferSymbol) : undefined;
            if (plan && node.name.text === "length") {
              return factory.createPropertyAccessExpression(
                arrayFor(plan, plan.fields[0]!),
                "length",
              );
            }
          }
          return ts.visitEachChild(node, (child) => rewriteExpr(child, aliases), context);
        };

        const rewriteStatements = (input: readonly ts.Statement[]): ts.Statement[] => {
          const out: ts.Statement[] = [];
          const aliases = new Map<ts.Symbol, Alias>();
          for (const statement of input) {
            const plan = statements.get(statement);
            if (plan) {
              out.push(
                ...plan.fields.map((field) =>
                  factory.createVariableStatement(
                    undefined,
                    factory.createVariableDeclarationList(
                      [
                        factory.createVariableDeclaration(
                          arrayFor(plan, field),
                          undefined,
                          undefined,
                          factory.createArrayLiteralExpression(),
                        ),
                      ],
                      ts.NodeFlags.Const,
                    ),
                  ),
                ),
              );
              continue;
            }
            if (
              ts.isVariableStatement(statement) &&
              statement.declarationList.declarations.length === 1
            ) {
              const decl = statement.declarationList.declarations[0]!;
              let init = decl.initializer;
              while (init && ts.isNonNullExpression(init)) init = init.expression;
              if (init && ts.isElementAccessExpression(init) && ts.isIdentifier(init.expression)) {
                const bufferSymbol = checker.getSymbolAtLocation(init.expression);
                const plan = bufferSymbol ? plans.get(bufferSymbol) : undefined;
                const aliasSymbol = ts.isIdentifier(decl.name)
                  ? checker.getSymbolAtLocation(decl.name)
                  : undefined;
                if (plan && aliasSymbol) {
                  aliases.set(aliasSymbol, { plan, index: init.argumentExpression });
                  continue;
                }
              }
            }
            if (
              ts.isExpressionStatement(statement) &&
              ts.isBinaryExpression(statement.expression) &&
              statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
              ts.isPropertyAccessExpression(statement.expression.left) &&
              statement.expression.left.name.text === "length"
            ) {
              const assignment = statement.expression;
              const left = assignment.left;
              const receiver = ts.isPropertyAccessExpression(left) ? left.expression : undefined;
              const bufferSymbol =
                receiver && ts.isIdentifier(receiver)
                  ? checker.getSymbolAtLocation(receiver)
                  : undefined;
              const plan = bufferSymbol ? plans.get(bufferSymbol) : undefined;
              if (plan) {
                out.push(
                  ...plan.fields.map((field) =>
                    factory.createExpressionStatement(
                      factory.createAssignment(
                        factory.createPropertyAccessExpression(arrayFor(plan, field), "length"),
                        assignment.right,
                      ),
                    ),
                  ),
                );
                continue;
              }
            }
            if (
              ts.isExpressionStatement(statement) &&
              ts.isCallExpression(statement.expression) &&
              ts.isPropertyAccessExpression(statement.expression.expression)
            ) {
              const callee = statement.expression.expression;
              const bufferSymbol = ts.isIdentifier(callee.expression)
                ? checker.getSymbolAtLocation(callee.expression)
                : undefined;
              const plan = bufferSymbol ? plans.get(bufferSymbol) : undefined;
              if (plan && callee.name.text === "push") {
                const pushed = pushedFields(statement.expression.arguments[0]!, checker)!;
                out.push(
                  ...plan.fields.map((field) =>
                    factory.createExpressionStatement(
                      factory.createCallExpression(
                        factory.createPropertyAccessExpression(arrayFor(plan, field), "push"),
                        undefined,
                        [pushed.get(field)!],
                      ),
                    ),
                  ),
                );
                continue;
              }
            }
            const nested = ts.visitNode(statement, visit, ts.isStatement)!;
            out.push(ts.visitNode(nested, (child) => rewriteExpr(child, aliases), ts.isStatement)!);
          }
          return out;
        };

        const visit = (node: ts.Node): ts.Node => {
          if (isNoTransformRoot(node, artifact.noTransformNodes)) return node;
          if (ts.isSourceFile(node)) return ts.visitEachChild(node, visit, context);
          if (ts.isBlock(node))
            return factory.updateBlock(node, rewriteStatements(node.statements));
          return ts.visitEachChild(node, visit, context);
        };

        return ts.visitNode(sourceFile, visit, ts.isSourceFile);
      };
    };
  },
};
