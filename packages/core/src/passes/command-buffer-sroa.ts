import * as ts from "typescript";
import type { Artifact } from "../artifact.ts";
import type { Pass } from "../pass.ts";
import { recordDecision, siteOf } from "../artifact.ts";
import {
  enclosingScope,
  findReferences,
  isAnonymousFunctionDefinition,
  isAssignmentTarget,
  isExportedBinding,
  isInNestedFunction,
  unchangedSince,
  valueSymbol,
  writtenSymbols,
} from "../analysis/references.ts";
import { isDuplicable, isProvablyPure } from "../analysis/purity.ts";
import { integerConstantValue } from "../analysis/constant.ts";
import { type Assumptions, isConstList, isLetList, isLexicalList } from "../analysis/evidence.ts";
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
  if (!isLexicalList(list) || list.declarations.length !== 1) return undefined;
  const declaration = list.declarations[0]!;
  if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return undefined;
  if (isExportedBinding(declaration, checker)) return undefined;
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

/** What one `push` stores and what the original evaluates to build it. */
interface Pushed {
  /** Field name to value, in the order the object defines its fields. */
  readonly fields: ReadonlyMap<string, ts.Expression>;
  /** Every expression the original evaluates, in its order. */
  readonly evaluated: readonly ts.Expression[];
  /** May each field value be written straight into its own `push`? */
  readonly direct: boolean;
}

function isConstantLiteral(node: ts.Expression): boolean {
  return (
    ts.isNumericLiteral(node) ||
    ts.isStringLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  );
}

/**
 * A call to a helper whose whole body is `return { field: parameter, ... }`.
 * The fields then hold the arguments. Anything else in the object would have
 * to be moved out of the helper, where its names mean something else.
 */
function returnObjectFields(call: ts.CallExpression, checker: ts.TypeChecker): Pushed | undefined {
  if (!ts.isIdentifier(call.expression) || call.questionDotToken) return undefined;
  const symbol = checker.getSymbolAtLocation(call.expression);
  const declaration = symbol?.valueDeclaration;
  if (!symbol || !declaration || !ts.isFunctionDeclaration(declaration) || !declaration.body) {
    return undefined;
  }
  if (symbol.declarations?.length !== 1) return undefined;
  if (writtenSymbols(declaration.getSourceFile(), checker).has(symbol)) return undefined;
  if (
    declaration.asteriskToken ||
    declaration.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
  ) {
    return undefined;
  }
  if (declaration.body.statements.length !== 1) return undefined;
  const ret = declaration.body.statements[0]!;
  if (
    !ts.isReturnStatement(ret) ||
    !ret.expression ||
    !ts.isObjectLiteralExpression(ret.expression)
  ) {
    return undefined;
  }
  const params: ts.Symbol[] = [];
  for (const param of declaration.parameters) {
    const paramSymbol = ts.isIdentifier(param.name)
      ? checker.getSymbolAtLocation(param.name)
      : undefined;
    if (!paramSymbol || param.dotDotDotToken || param.initializer) return undefined;
    params.push(paramSymbol);
  }
  const args = call.arguments;
  if (args.length !== params.length || args.some((arg) => ts.isSpreadElement(arg))) {
    return undefined;
  }
  const fields = new Map<string, ts.Expression>();
  const uses = params.map(() => 0);
  for (const property of ret.expression.properties) {
    let field: string | undefined;
    let value: ts.Expression;
    if (ts.isShorthandPropertyAssignment(property)) {
      field = property.name.text;
      value = property.name;
    } else if (ts.isPropertyAssignment(property)) {
      field = staticPropertyName(property.name);
      value = property.initializer;
    } else return undefined;
    if (!field || field === "__proto__" || fields.has(field)) return undefined;
    if (isConstantLiteral(value)) {
      fields.set(field, value);
      continue;
    }
    const valueOf = ts.isIdentifier(value) ? valueSymbol(value, checker) : undefined;
    const index = valueOf ? params.indexOf(valueOf) : -1;
    if (index < 0) return undefined;
    uses[index] = uses[index]! + 1;
    fields.set(field, args[index]!);
  }
  return {
    fields,
    evaluated: args,
    direct: args.every(
      (arg, index) =>
        isProvablyPure(arg, checker) &&
        !isAnonymousFunctionDefinition(arg) &&
        (uses[index]! <= 1 || isDuplicable(arg, checker)),
    ),
  };
}

function pushedFields(argument: ts.Expression, checker: ts.TypeChecker): Pushed | undefined {
  if (ts.isObjectLiteralExpression(argument)) {
    const fields = new Map<string, ts.Expression>();
    for (const property of argument.properties) {
      let field: string | undefined;
      let value: ts.Expression;
      if (ts.isShorthandPropertyAssignment(property)) {
        field = property.name.text;
        value = property.name;
      } else if (ts.isPropertyAssignment(property)) {
        field = staticPropertyName(property.name);
        value = property.initializer;
      } else return undefined;
      // A repeated key keeps only its last value but evaluates both, and
      // `__proto__` sets the prototype in place of a field.
      if (!field || field === "__proto__" || fields.has(field)) return undefined;
      // In the object the function is named after its key. In an array it has no name.
      if (isAnonymousFunctionDefinition(value)) return undefined;
      fields.set(field, value);
    }
    const evaluated = [...fields.values()];
    return {
      fields,
      evaluated,
      direct: evaluated.every((value) => isProvablyPure(value, checker)),
    };
  }
  if (ts.isCallExpression(argument)) return returnObjectFields(argument, checker);
  return undefined;
}

/** The statement `node` makes up on its own, when it is directly inside a block. */
function blockStatement(node: ts.Node): ts.Statement | undefined {
  const statement = node.parent;
  return ts.isExpressionStatement(statement) && ts.isBlock(statement.parent)
    ? statement
    : undefined;
}

function isWrite(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) {
    return (
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    );
  }
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
    return (
      parent.operator === ts.SyntaxKind.PlusPlusToken ||
      parent.operator === ts.SyntaxKind.MinusMinusToken
    );
  }
  return ts.isDeleteExpression(parent);
}

/**
 * Check `const command = buffer[index]`, the only indexed read the rewrite
 * handles. Every use of `command` must read one of its fields, and the index
 * must keep its value for as long as `command` is in scope.
 */
/**
 * The loop that proves `index` names an element that exists: the nearest loop
 * around `block` must be `for (let index = N; index < buffer.length; index++)`
 * with N a whole number that is not negative. A read of a missing element
 * gives undefined, and reading a field of that throws. The field arrays would
 * give undefined and carry on.
 */
function boundingLoop(
  block: ts.Block,
  index: ts.Identifier,
  indexSymbol: ts.Symbol,
  buffer: ts.Symbol,
  checker: ts.TypeChecker,
): ts.ForStatement | undefined {
  let loop: ts.Node = block.parent;
  while (loop && !ts.isForStatement(loop)) {
    if (ts.isFunctionLike(loop) || ts.isIterationStatement(loop, false)) return undefined;
    loop = loop.parent;
  }
  if (!loop || !ts.isForStatement(loop)) return undefined;
  const { initializer, condition, incrementor } = loop;
  if (!initializer || !isLetList(initializer) || initializer.declarations.length !== 1) {
    return undefined;
  }
  const declaration = initializer.declarations[0]!;
  if (
    !ts.isIdentifier(declaration.name) ||
    checker.getSymbolAtLocation(declaration.name) !== indexSymbol ||
    !declaration.initializer ||
    !ts.isNumericLiteral(declaration.initializer)
  ) {
    return undefined;
  }
  const start = Number(declaration.initializer.text);
  if (!Number.isSafeInteger(start) || start < 0) return undefined;
  if (
    !condition ||
    !ts.isBinaryExpression(condition) ||
    condition.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
    !ts.isIdentifier(condition.left) ||
    checker.getSymbolAtLocation(condition.left) !== indexSymbol ||
    !ts.isPropertyAccessExpression(condition.right) ||
    condition.right.name.text !== "length" ||
    !ts.isIdentifier(condition.right.expression) ||
    checker.getSymbolAtLocation(condition.right.expression) !== buffer
  ) {
    return undefined;
  }
  const unit =
    incrementor !== undefined &&
    (((ts.isPostfixUnaryExpression(incrementor) || ts.isPrefixUnaryExpression(incrementor)) &&
      incrementor.operator === ts.SyntaxKind.PlusPlusToken &&
      ts.isIdentifier(incrementor.operand) &&
      checker.getSymbolAtLocation(incrementor.operand) === indexSymbol) ||
      (ts.isBinaryExpression(incrementor) &&
        incrementor.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
        ts.isIdentifier(incrementor.left) &&
        checker.getSymbolAtLocation(incrementor.left) === indexSymbol &&
        integerConstantValue(incrementor.right, checker) === 1));
  if (!unit) return undefined;
  // Only the step may move the index.
  const written = findReferences(indexSymbol, loop, checker).some(
    (ref) =>
      isAssignmentTarget(ref) &&
      !(incrementor && ref.pos >= incrementor.pos && ref.end <= incrementor.end),
  );
  return written || index.text !== declaration.name.text ? undefined : loop;
}

function commandReadProblem(
  access: ts.ElementAccessExpression,
  buffer: ts.Symbol,
  checker: ts.TypeChecker,
  reads: string[],
  blocks: ts.Node[],
): string | undefined {
  let value: ts.Expression = access;
  while (ts.isNonNullExpression(value.parent)) value = value.parent;
  const declaration = value.parent;
  if (
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer !== value ||
    !ts.isIdentifier(declaration.name) ||
    !isConstList(declaration.parent) ||
    declaration.parent.declarations.length !== 1 ||
    !ts.isVariableStatement(declaration.parent.parent) ||
    !ts.isBlock(declaration.parent.parent.parent)
  ) {
    return "an indexed command is not read into its own constant";
  }
  const block = declaration.parent.parent.parent;
  const index = access.argumentExpression;
  if (ts.isIdentifier(index)) {
    const symbol = checker.getSymbolAtLocation(index);
    const scope = enclosingScope(block);
    // A write in the block, or in a closure the block may call, moves the index.
    if (
      !symbol ||
      findReferences(symbol, scope, checker).some(
        (ref) =>
          isAssignmentTarget(ref) &&
          ((ref.pos >= block.pos && ref.end <= block.end) || isInNestedFunction(ref, scope)),
      )
    )
      return "the command index changes while the command is in use";
    // Each field read is rewritten to name the index, so the name must still mean it there.
    const shadowed = (node: ts.Node): boolean =>
      (ts.isIdentifier(node) &&
        node.text === index.text &&
        !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
        valueSymbol(node, checker) !== symbol) ||
      (ts.forEachChild(node, shadowed) ?? false);
    if (shadowed(block)) return "the command index name is redeclared while the command is in use";
    const loop = boundingLoop(block, index, symbol, buffer, checker);
    if (!loop) return "no loop bound shows the indexed command exists";
    // A reset anywhere in the loop can empty the buffer after the bound was checked.
    blocks.push(loop);
  } else {
    return "no loop bound shows the indexed command exists";
  }
  const symbol = checker.getSymbolAtLocation(declaration.name);
  if (!symbol) return "the command has no symbol";
  for (const ref of findReferences(symbol, block, checker)) {
    if (ref === declaration.name) continue;
    const read = ref.parent;
    if (!ts.isPropertyAccessExpression(read) || read.expression !== ref)
      return "a command escapes through a use that is not a field read";
    // A closure reads the field when it runs, after the index or the buffer has moved on.
    if (isInNestedFunction(ref, block)) return "a command is captured by a closure";
    if (isWrite(read)) return "a command field is written";
    if (ts.isCallExpression(read.parent) && read.parent.expression === read)
      return "a command field is called as a method";
    reads.push(read.name.text);
  }
  blocks.push(block);
  return undefined;
}

/**
 * Accept only the uses that the rewrite below replaces. The declaration is
 * removed, so any other use would refer to a missing variable.
 */
function classifyBuffer(
  statement: ts.VariableStatement,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  assumptions: Assumptions,
):
  | { readonly ok: true; readonly fields: readonly string[] }
  | { readonly ok: false; readonly reason: string } {
  // The rewrite replaces one `push` of an object by a `push` per field. That
  // is the same only while `push` is the built-in, and no code in this file
  // shows that Array.prototype still holds it.
  if (!assumptions.builtinPrototypes)
    return { ok: false, reason: "Array.prototype.push can be replaced, and would see other calls" };
  if (!ts.isBlock(statement.parent))
    return { ok: false, reason: "command buffer is not in a block" };
  const scope = enclosingScope(statement);
  let fields: readonly string[] | undefined;
  const reads: string[] = [];
  const blocks: ts.Node[] = [];
  const resets: ts.Node[] = [];
  for (const ref of findReferences(symbol, scope, checker)) {
    const parent = ref.parent;
    if (ts.isVariableDeclaration(parent) && parent.name === ref) continue;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === ref) {
      if (parent.name.text === "length") {
        if (!isWrite(parent)) continue;
        const assignment = parent.parent;
        if (
          ts.isBinaryExpression(assignment) &&
          assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          // Any other length leaves or creates elements that are not commands.
          ts.isNumericLiteral(assignment.right) &&
          assignment.right.text === "0" &&
          blockStatement(assignment)
        ) {
          resets.push(assignment);
          continue;
        }
        return { ok: false, reason: "command buffer length is written other than by a reset" };
      }
      if (
        parent.name.text === "push" &&
        ts.isCallExpression(parent.parent) &&
        parent.parent.expression === parent
      ) {
        const arg = parent.parent.arguments[0];
        if (!arg || parent.parent.arguments.length !== 1)
          return { ok: false, reason: "push arity is not one" };
        if (!blockStatement(parent.parent))
          return { ok: false, reason: "push is not a statement of its own" };
        const pushed = pushedFields(arg, checker);
        if (!pushed) return { ok: false, reason: "pushed command is not a plain object" };
        const names = [...pushed.fields.keys()];
        fields ??= names;
        // The same order keeps the evaluation order of the field values.
        if (names.length !== fields.length || names.some((name, at) => name !== fields![at]))
          return { ok: false, reason: "pushed commands have different fields" };
        continue;
      }
      return { ok: false, reason: "command buffer property access is not length or push" };
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === ref) {
      const problem = commandReadProblem(parent, symbol, checker, reads, blocks);
      if (problem) return { ok: false, reason: problem };
      continue;
    }
    return { ok: false, reason: "command buffer escapes through a non-buffer use" };
  }
  if (!fields?.length) return { ok: false, reason: "command buffer has no object pushes" };
  if (reads.some((name) => !fields!.includes(name)))
    return { ok: false, reason: "a command field is read that no push defines" };
  // A reset drops the field arrays, but a command read earlier keeps its values.
  const inside = (node: ts.Node, block: ts.Node) => node.pos >= block.pos && node.end <= block.end;
  if (
    resets.some(
      (reset) => enclosingScope(reset) !== scope || blocks.some((block) => inside(reset, block)),
    )
  )
    return { ok: false, reason: "the buffer can be reset while a command is in use" };
  return { ok: true, fields };
}

/**
 * Build the pass. With no assumption it rewrites nothing: the rewrite stands
 * on `Array.prototype.push` being the built-in.
 */
export function createCommandBufferSroaPass(assumptions: Assumptions = {}): Pass {
  return {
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
              const classified = classifyBuffer(node, buffer.symbol, checker, assumptions);
              // The uses were read from the scope as parsed.
              if (classified.ok && !unchanged(enclosingScope(node))) return;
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
        let unchanged: (node: ts.Node) => boolean = () => true;
        return (sourceFile) => {
          unchanged = unchangedSince(artifact.sourceFile, sourceFile);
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
                if (
                  init &&
                  ts.isElementAccessExpression(init) &&
                  ts.isIdentifier(init.expression)
                ) {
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
                  const values = new Map<ts.Expression, ts.Expression>();
                  const temps: ts.VariableDeclaration[] = [];
                  if (!pushed.direct) {
                    // One object push evaluates every value and then stores them
                    // all. Evaluate them first here too, so a value that throws
                    // or pushes to this buffer leaves the field arrays in step.
                    for (const expression of pushed.evaluated) {
                      const temp = factory.createUniqueName("_hyloCmd");
                      values.set(expression, temp);
                      temps.push(
                        factory.createVariableDeclaration(temp, undefined, undefined, expression),
                      );
                    }
                  }
                  const pushes = plan.fields.map((field) => {
                    const value = pushed.fields.get(field)!;
                    return factory.createExpressionStatement(
                      factory.createCallExpression(
                        factory.createPropertyAccessExpression(arrayFor(plan, field), "push"),
                        undefined,
                        [values.get(value) ?? value],
                      ),
                    );
                  });
                  if (temps.length === 0) out.push(...pushes);
                  else
                    out.push(
                      factory.createBlock(
                        [
                          factory.createVariableStatement(
                            undefined,
                            factory.createVariableDeclarationList(temps, ts.NodeFlags.Const),
                          ),
                          ...pushes,
                        ],
                        true,
                      ),
                    );
                  continue;
                }
              }
              const nested = ts.visitNode(statement, visit, ts.isStatement)!;
              out.push(
                ts.visitNode(nested, (child) => rewriteExpr(child, aliases), ts.isStatement)!,
              );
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
}

export const commandBufferSroaPass: Pass = createCommandBufferSroaPass();
