import * as ts from "typescript";
import { isDuplicable, isProvablyPure } from "./purity.ts";
import { isAnonymousFunctionDefinition, writtenSymbols } from "./references.ts";

export type FieldValueState =
  | "initialized"
  | "maybe-uninitialized"
  | "conditionally-assigned"
  | "branch-assigned"
  | "overwritten";

export interface PlainObjectLiteral {
  readonly literal: ts.ObjectLiteralExpression;
  readonly keys: readonly string[];
  readonly inits: ReadonlyMap<string, ts.Expression>;
  readonly propNames: ReadonlyMap<string, ts.PropertyName>;
}

function staticPropertyKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    const expr = name.expression;
    if (ts.isStringLiteral(expr) || ts.isNumericLiteral(expr)) return expr.text;
  }
  return undefined;
}

export interface FieldWrite {
  readonly key: string;
  readonly value: ts.Expression;
  readonly origName: ts.Node;
  readonly statement: ts.Statement;
  readonly precedingStatements: readonly ts.Statement[];
  readonly state: FieldValueState;
}

export interface FieldStateAnalysis {
  readonly base: PlainObjectLiteral;
  readonly writes: readonly FieldWrite[];
  readonly blockingPredicate?: string;
}

export function asPlainObjectLiteral(expr: ts.Expression): PlainObjectLiteral | undefined {
  let current = expr;
  while (
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  if (!ts.isObjectLiteralExpression(current)) return undefined;

  const keys: string[] = [];
  const inits = new Map<string, ts.Expression>();
  const propNames = new Map<string, ts.PropertyName>();
  for (const prop of current.properties) {
    if (ts.isPropertyAssignment(prop)) {
      const name = prop.name;
      const key = staticPropertyKey(name);
      if (key === undefined || inits.has(key)) return undefined;
      keys.push(key);
      inits.set(key, prop.initializer);
      propNames.set(key, name);
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      const key = prop.name.text;
      if (inits.has(key)) return undefined;
      keys.push(key);
      inits.set(key, prop.name);
      propNames.set(key, prop.name);
    } else {
      return undefined;
    }
  }
  return { literal: current, keys, inits, propNames };
}

export function referencesSymbol(
  node: ts.Node,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(n) && checker.getSymbolAtLocation(n) === symbol) {
      found = true;
      return;
    }
    n.forEachChild(visit);
  };
  visit(node);
  return found;
}

function singleExpression(stmt: ts.Statement): ts.Expression | undefined {
  if (ts.isExpressionStatement(stmt)) return stmt.expression;
  if (ts.isBlock(stmt) && stmt.statements.length === 1) {
    const inner = stmt.statements[0]!;
    if (ts.isExpressionStatement(inner)) return inner.expression;
  }
  return undefined;
}

function assignmentTarget(
  expr: ts.Expression,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
): { key: string; right: ts.Expression; origName: ts.Node } | undefined {
  if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
    return undefined;
  }

  if (
    ts.isPropertyAccessExpression(expr.left) &&
    ts.isIdentifier(expr.left.expression) &&
    checker.getSymbolAtLocation(expr.left.expression) === symbol
  ) {
    return { key: expr.left.name.text, right: expr.right, origName: expr.left.name };
  }

  if (
    ts.isElementAccessExpression(expr.left) &&
    ts.isIdentifier(expr.left.expression) &&
    checker.getSymbolAtLocation(expr.left.expression) === symbol
  ) {
    const arg = expr.left.argumentExpression;
    if (ts.isStringLiteral(arg) || ts.isNumericLiteral(arg)) {
      return { key: arg.text, right: expr.right, origName: arg };
    }
  }

  return undefined;
}

function staticElementKey(expr: ts.Expression): string | undefined {
  return ts.isStringLiteral(expr) || ts.isNumericLiteral(expr) ? expr.text : undefined;
}

/**
 * May a second copy of a field's initializer stand in for a read of the field?
 * The copy runs later than the initializer did, after other field values have
 * been computed. It gives the same value only if it creates nothing and reads
 * only bindings that are never assigned: a copy of `[0, 0]` is another array,
 * and a copy of `n` or `p.x` reads whatever a call in between left there.
 */
function isRepeatableInitializer(init: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!isDuplicable(init, checker)) return false;
  const written = writtenSymbols(init.getSourceFile(), checker);
  const changes = (node: ts.Node): boolean => {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return true;
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      return !symbol || written.has(symbol);
    }
    return ts.forEachChild(node, changes) ?? false;
  };
  return !changes(init);
}

function substituteKnownFieldReads(
  expr: ts.Expression,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  factory: ts.NodeFactory,
  knownInits: ReadonlyMap<string, ts.Expression>,
): ts.Expression | undefined {
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    checker.getSymbolAtLocation(expr.expression) === symbol
  ) {
    const init = knownInits.get(expr.name.text);
    return init && isRepeatableInitializer(init, checker) ? init : undefined;
  }
  if (
    ts.isElementAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    checker.getSymbolAtLocation(expr.expression) === symbol
  ) {
    const key = staticElementKey(expr.argumentExpression);
    const init = key ? knownInits.get(key) : undefined;
    return init && isRepeatableInitializer(init, checker) ? init : undefined;
  }
  if (ts.isIdentifier(expr) && checker.getSymbolAtLocation(expr) === symbol) return undefined;

  if (!referencesSymbol(expr, symbol, checker)) return expr;

  if (ts.isParenthesizedExpression(expr)) {
    const inner = substituteKnownFieldReads(expr.expression, symbol, checker, factory, knownInits);
    return inner ? factory.createParenthesizedExpression(inner) : undefined;
  }
  if (ts.isPrefixUnaryExpression(expr)) {
    const operand = substituteKnownFieldReads(expr.operand, symbol, checker, factory, knownInits);
    return operand ? factory.createPrefixUnaryExpression(expr.operator, operand) : undefined;
  }
  if (ts.isBinaryExpression(expr)) {
    const left = substituteKnownFieldReads(expr.left, symbol, checker, factory, knownInits);
    const right = substituteKnownFieldReads(expr.right, symbol, checker, factory, knownInits);
    return left && right
      ? factory.createBinaryExpression(left, expr.operatorToken.kind, right)
      : undefined;
  }
  if (ts.isConditionalExpression(expr)) {
    const condition = substituteKnownFieldReads(
      expr.condition,
      symbol,
      checker,
      factory,
      knownInits,
    );
    const whenTrue = substituteKnownFieldReads(expr.whenTrue, symbol, checker, factory, knownInits);
    const whenFalse = substituteKnownFieldReads(
      expr.whenFalse,
      symbol,
      checker,
      factory,
      knownInits,
    );
    return condition && whenTrue && whenFalse
      ? factory.createConditionalExpression(condition, undefined, whenTrue, undefined, whenFalse)
      : undefined;
  }
  return undefined;
}

function parseFieldWrite(
  stmt: ts.Statement,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  factory: ts.NodeFactory,
  knownInits: ReadonlyMap<string, ts.Expression>,
): FieldWrite | undefined {
  if (ts.isExpressionStatement(stmt)) {
    const assignment = assignmentTarget(stmt.expression, symbol, checker);
    if (!assignment) return undefined;
    // As a property definition the function would be named after the key.
    if (isAnonymousFunctionDefinition(assignment.right)) return undefined;
    const value = substituteKnownFieldReads(assignment.right, symbol, checker, factory, knownInits);
    if (!value) return undefined;
    return {
      key: assignment.key,
      value,
      origName: assignment.origName,
      statement: stmt,
      precedingStatements: [],
      state: "initialized",
    };
  }

  if (ts.isIfStatement(stmt) && !stmt.elseStatement) {
    const inner = singleExpression(stmt.thenStatement);
    const assignment = inner ? assignmentTarget(inner, symbol, checker) : undefined;
    if (
      assignment &&
      !isAnonymousFunctionDefinition(assignment.right) &&
      !referencesSymbol(stmt.expression, symbol, checker) &&
      !referencesSymbol(assignment.right, symbol, checker)
    ) {
      return {
        key: assignment.key,
        value: factory.createConditionalExpression(
          stmt.expression,
          undefined,
          assignment.right,
          undefined,
          factory.createIdentifier("undefined"),
        ),
        origName: assignment.origName,
        statement: stmt,
        precedingStatements: [],
        state: "conditionally-assigned",
      };
    }
  }

  return undefined;
}

function assignmentStatements(stmt: ts.Statement): readonly ts.Statement[] | undefined {
  if (ts.isBlock(stmt)) return stmt.statements;
  return [stmt];
}

interface BranchAssignment {
  readonly key: string;
  readonly value: ts.Expression;
  readonly origName: ts.Node;
}

function branchAssignments(
  stmt: ts.Statement,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
): readonly BranchAssignment[] | undefined {
  const statements = assignmentStatements(stmt);
  if (!statements || statements.length === 0) return undefined;

  const assignments: BranchAssignment[] = [];
  for (const branchStmt of statements) {
    if (!ts.isExpressionStatement(branchStmt)) return undefined;
    const assignment = assignmentTarget(branchStmt.expression, symbol, checker);
    if (!assignment || referencesSymbol(assignment.right, symbol, checker)) return undefined;
    if (isAnonymousFunctionDefinition(assignment.right)) return undefined;
    assignments.push({
      key: assignment.key,
      value: assignment.right,
      origName: assignment.origName,
    });
  }
  return assignments;
}

function parseBranchWrites(
  stmt: ts.Statement,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
  factory: ts.NodeFactory,
): readonly FieldWrite[] | undefined {
  if (!ts.isIfStatement(stmt) || !stmt.elseStatement) return undefined;
  if (referencesSymbol(stmt.expression, symbol, checker)) return undefined;

  const thenAssignments = branchAssignments(stmt.thenStatement, symbol, checker);
  const elseAssignments = branchAssignments(stmt.elseStatement, symbol, checker);
  if (
    !thenAssignments ||
    !elseAssignments ||
    thenAssignments.length !== elseAssignments.length ||
    thenAssignments.length === 0
  ) {
    return undefined;
  }
  // With several fields the condition is evaluated once per field. That is the
  // same answer each time only if no field value in between can change it.
  if (
    thenAssignments.length > 1 &&
    ![
      stmt.expression,
      ...thenAssignments.map((a) => a.value),
      ...elseAssignments.map((a) => a.value),
    ].every((expression) => isProvablyPure(expression, checker))
  ) {
    return undefined;
  }

  const writes: FieldWrite[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < thenAssignments.length; i++) {
    const thenAssignment = thenAssignments[i]!;
    const elseAssignment = elseAssignments[i]!;
    if (thenAssignment.key !== elseAssignment.key || seen.has(thenAssignment.key)) {
      return undefined;
    }
    seen.add(thenAssignment.key);
    writes.push({
      key: thenAssignment.key,
      value: factory.createConditionalExpression(
        stmt.expression,
        undefined,
        thenAssignment.value,
        undefined,
        elseAssignment.value,
      ),
      origName: thenAssignment.origName,
      statement: stmt,
      precedingStatements: [],
      state: "branch-assigned",
    });
  }
  return writes;
}

function isPureBarrier(stmt: ts.Statement, checker: ts.TypeChecker): boolean {
  return ts.isExpressionStatement(stmt) && isProvablyPure(stmt.expression, checker);
}

function containsAwaitOrYield(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isAwaitExpression(n) || n.kind === ts.SyntaxKind.YieldExpression) {
      found = true;
      return;
    }
    n.forEachChild(visit);
  };
  visit(node);
  return found;
}

function movableExpressionBarrier(
  stmt: ts.Statement,
  symbol: ts.Symbol,
  checker: ts.TypeChecker,
): ts.ExpressionStatement | undefined {
  if (!ts.isExpressionStatement(stmt)) return undefined;
  if (containsAwaitOrYield(stmt.expression)) return undefined;
  if (referencesSymbol(stmt.expression, symbol, checker)) return undefined;
  return stmt;
}

function withPrecedingStatements(
  write: FieldWrite,
  precedingStatements: readonly ts.ExpressionStatement[],
  factory: ts.NodeFactory,
): FieldWrite {
  if (precedingStatements.length === 0) return write;
  return {
    ...write,
    value: factory.createParenthesizedExpression(
      factory.createCommaListExpression([
        ...precedingStatements.map((stmt) => stmt.expression),
        write.value,
      ]),
    ),
    precedingStatements,
  };
}

export function analyzeFieldStateAfterDeclaration(options: {
  readonly declaration: ts.VariableDeclaration;
  readonly symbol: ts.Symbol;
  readonly statements: readonly ts.Statement[];
  readonly statementIndex: number;
  readonly checker: ts.TypeChecker;
  readonly factory: ts.NodeFactory;
  readonly allowPureInterleaving?: boolean;
}): FieldStateAnalysis | undefined {
  const { declaration, symbol, statements, statementIndex, checker, factory } = options;
  if (!declaration.initializer) return undefined;
  const base = asPlainObjectLiteral(declaration.initializer);
  if (!base) return undefined;
  // With a prototype of its own, `o.x = v` can call an inherited setter. A
  // property in the literal never does.
  if (base.inits.has("__proto__")) return undefined;

  const assigned = new Set(base.keys);
  const knownInits = new Map(base.inits);
  const writes: FieldWrite[] = [];
  let pendingBarriers: ts.ExpressionStatement[] = [];
  let crossedBarrier = false;
  for (let i = statementIndex + 1; i < statements.length; i++) {
    const stmt = statements[i]!;
    const write = parseFieldWrite(stmt, symbol, checker, factory, knownInits);
    if (write) {
      if (assigned.has(write.key)) {
        return {
          base,
          writes,
          blockingPredicate: `field ${write.key} is overwritten before stabilization`,
        };
      }
      if (crossedBarrier && !isProvablyPure(write.value, checker)) {
        return {
          base,
          writes,
          blockingPredicate: `field ${write.key} initializer is effectful across an interleaved statement`,
        };
      }
      assigned.add(write.key);
      const sequencedWrite = withPrecedingStatements(write, pendingBarriers, factory);
      knownInits.set(write.key, sequencedWrite.value);
      writes.push(sequencedWrite);
      pendingBarriers = [];
      continue;
    }
    const branchWrites = parseBranchWrites(stmt, symbol, checker, factory);
    if (branchWrites) {
      if (pendingBarriers.length > 0) {
        return { base, writes, blockingPredicate: "interleaved statement is a kill point" };
      }
      for (const branchWrite of branchWrites) {
        if (assigned.has(branchWrite.key)) {
          return {
            base,
            writes,
            blockingPredicate: `field ${branchWrite.key} is overwritten before stabilization`,
          };
        }
        if (crossedBarrier && !isProvablyPure(branchWrite.value, checker)) {
          return {
            base,
            writes,
            blockingPredicate: `field ${branchWrite.key} initializer is effectful across an interleaved statement`,
          };
        }
      }
      for (const branchWrite of branchWrites) {
        assigned.add(branchWrite.key);
        knownInits.set(branchWrite.key, branchWrite.value);
        writes.push(branchWrite);
      }
      continue;
    }

    if (referencesSymbol(stmt, symbol, checker)) {
      return { base, writes, blockingPredicate: "object is used before field-state closes" };
    }

    const barrier = movableExpressionBarrier(stmt, symbol, checker);
    if (barrier) {
      pendingBarriers.push(barrier);
      crossedBarrier = true;
      continue;
    }

    if (!options.allowPureInterleaving || !isPureBarrier(stmt, checker)) {
      return { base, writes, blockingPredicate: "interleaved statement is a kill point" };
    }
    crossedBarrier = true;
  }

  return { base, writes };
}

export function analyzeFieldStateAfterAssignment(options: {
  readonly assignmentStatement: ts.Statement;
  readonly initializer: ts.Expression;
  readonly symbol: ts.Symbol;
  readonly statements: readonly ts.Statement[];
  readonly statementIndex: number;
  readonly checker: ts.TypeChecker;
  readonly factory: ts.NodeFactory;
  readonly allowPureInterleaving?: boolean;
}): FieldStateAnalysis | undefined {
  const { assignmentStatement, initializer, symbol, statements, statementIndex, checker, factory } =
    options;
  const base = asPlainObjectLiteral(initializer);
  if (!base) return undefined;
  // With a prototype of its own, `o.x = v` can call an inherited setter. A
  // property in the literal never does.
  if (base.inits.has("__proto__")) return undefined;

  const assigned = new Set(base.keys);
  const knownInits = new Map(base.inits);
  const writes: FieldWrite[] = [];
  let pendingBarriers: ts.ExpressionStatement[] = [];
  let crossedBarrier = false;
  for (let i = statementIndex + 1; i < statements.length; i++) {
    const stmt = statements[i]!;
    const write = parseFieldWrite(stmt, symbol, checker, factory, knownInits);
    if (write) {
      if (assigned.has(write.key)) {
        return {
          base,
          writes,
          blockingPredicate: `field ${write.key} is overwritten before stabilization`,
        };
      }
      if (crossedBarrier && !isProvablyPure(write.value, checker)) {
        return {
          base,
          writes,
          blockingPredicate: `field ${write.key} initializer is effectful across an interleaved statement`,
        };
      }
      assigned.add(write.key);
      const sequencedWrite = withPrecedingStatements(write, pendingBarriers, factory);
      knownInits.set(write.key, sequencedWrite.value);
      writes.push(sequencedWrite);
      pendingBarriers = [];
      continue;
    }
    const branchWrites = parseBranchWrites(stmt, symbol, checker, factory);
    if (branchWrites) {
      if (pendingBarriers.length > 0) {
        return { base, writes, blockingPredicate: "interleaved statement is a kill point" };
      }
      for (const branchWrite of branchWrites) {
        if (assigned.has(branchWrite.key)) {
          return {
            base,
            writes,
            blockingPredicate: `field ${branchWrite.key} is overwritten before stabilization`,
          };
        }
        if (crossedBarrier && !isProvablyPure(branchWrite.value, checker)) {
          return {
            base,
            writes,
            blockingPredicate: `field ${branchWrite.key} initializer is effectful across an interleaved statement`,
          };
        }
      }
      for (const branchWrite of branchWrites) {
        assigned.add(branchWrite.key);
        knownInits.set(branchWrite.key, branchWrite.value);
        writes.push(branchWrite);
      }
      continue;
    }

    if (stmt !== assignmentStatement && referencesSymbol(stmt, symbol, checker)) {
      return { base, writes, blockingPredicate: "object is used before field-state closes" };
    }

    const barrier = movableExpressionBarrier(stmt, symbol, checker);
    if (barrier) {
      pendingBarriers.push(barrier);
      crossedBarrier = true;
      continue;
    }

    if (!options.allowPureInterleaving || !isPureBarrier(stmt, checker)) {
      return { base, writes, blockingPredicate: "interleaved statement is a kill point" };
    }
    crossedBarrier = true;
  }

  return { base, writes };
}
