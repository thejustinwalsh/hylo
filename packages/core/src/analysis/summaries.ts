import * as ts from "typescript";
import { findReferences, isDirectEval, isInNestedFunction, writtenSymbols } from "./references.ts";

// Interprocedural escape/effect summaries (the audit's backlog 1, "what to build" 2
// and 5). For each same-module function declaration we compute, per parameter,
// whether the callee lets that parameter escape its own frame: returned, stored to
// a non-local binding or field, passed to a call that may retain it, reflectively
// observed, or used as a method receiver (its `this`). A parameter that suffers
// none of these does not leak, so passing a local to that argument does not make the
// local escape.
//
// Sound and monotone: anything we cannot summarize (an opaque or imported callee, a
// method call, a recursion cycle, an untracked use) is treated as a leak. The
// summaries produce escape *facts*; a non-leaking argument licenses hoist-to-scratch
// reuse and project-2 stack allocation, NOT scalar replacement (which still needs
// the object materialized at the call).

export interface FunctionSummary {
  /** By parameter index: does the callee let this parameter escape its frame? */
  readonly paramLeaks: readonly boolean[];
  /** By parameter index: the first leak reason, or undefined when it does not leak. */
  readonly leakReasons: readonly (string | undefined)[];
  /** By parameter index: does the callee reflectively observe this parameter? */
  readonly paramReflects: readonly boolean[];
  /** By parameter index: the first reflection reason, or undefined when it is not reflected. */
  readonly reflectReasons: readonly (string | undefined)[];
  /**
   * By parameter index: every property the callee, or a callee it forwards the
   * parameter to, reads or writes on it by a fixed name. Undefined when the
   * parameter leaks or a property is chosen at run time.
   */
  readonly paramKeys: readonly (ReadonlySet<string> | undefined)[];
}

type SummaryLookup = (fn: ts.Symbol) => FunctionSummary | undefined;

function isIdentityOperator(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
  );
}

function isTruthinessCondition(parent: ts.Node, ref: ts.Node): boolean {
  if (ts.isForStatement(parent)) return parent.condition === ref;
  if (ts.isConditionalExpression(parent)) return parent.condition === ref;
  return (
    (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) &&
    parent.expression === ref
  );
}

/**
 * Is the value of `node` only tested, never handed on? `p || q` and `q && p`
 * evaluate to `p` itself, so they count only when their own result is only
 * tested. `p && q` never evaluates to an object `p`.
 */
function isValueOnlyUse(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isParenthesizedExpression(parent)) return isValueOnlyUse(parent);
  if (isTruthinessCondition(parent, node)) return true;
  if (
    ts.isPrefixUnaryExpression(parent) &&
    parent.operator === ts.SyntaxKind.ExclamationToken &&
    parent.operand === node
  ) {
    return true;
  }
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.kind;
    // `==` converts an object by calling its `valueOf`, which receives it as `this`.
    if (isIdentityOperator(op)) return true;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken && parent.left === node) return true;
    if (
      op === ts.SyntaxKind.AmpersandAmpersandToken ||
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken
    ) {
      return isValueOnlyUse(parent);
    }
  }
  return false;
}

const REFLECTIVE_GLOBALS = new Set(["Object", "Reflect", "JSON"]);

function isReflectiveCallee(expr: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(expr)) return false;
  const base = expr.expression;
  return ts.isIdentifier(base) && REFLECTIVE_GLOBALS.has(base.text);
}

function directReflectiveUseReason(ref: ts.Identifier): string | undefined {
  const parent = ref.parent;
  if (
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
    parent.expression === ref &&
    ts.isDeleteExpression(parent.parent)
  ) {
    return "shape mutated by delete";
  }
  if (ts.isForInStatement(parent) && parent.expression === ref) {
    return "reflectively observed by for-in";
  }
  if ((ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) && parent.expression === ref) {
    return "reflectively observed by spread";
  }
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.InKeyword &&
    parent.right === ref
  ) {
    return "reflectively observed by the in operator";
  }
  if (
    ts.isCallExpression(parent) &&
    parent.arguments.includes(ref as ts.Expression) &&
    isReflectiveCallee(parent.expression)
  ) {
    return "reflectively observed by a builtin";
  }
  return undefined;
}

/** Why no parameter of `decl` can be tracked by name, if that is so. */
function opaqueFrameReason(decl: ts.FunctionDeclaration): string | undefined {
  if (decl.asteriskToken) return "generator keeps its arguments after the call returns";
  if (decl.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) {
    return "async function keeps its arguments after the call returns";
  }
  let reason: string | undefined;
  const visit = (node: ts.Node): void => {
    if (reason) return;
    if (isDirectEval(node)) reason = "direct eval can read every parameter";
    else if (ts.isWithStatement(node)) reason = "a with statement can read every parameter";
    else if (
      ts.isIdentifier(node) &&
      node.text === "arguments" &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    ) {
      reason = "the arguments object exposes every parameter";
    } else node.forEachChild(visit);
  };
  visit(decl);
  return reason;
}

/** The reason `param` is reflectively observed, or undefined if it provably is not. */
function paramReflectReason(
  param: ts.Symbol,
  declName: ts.Identifier,
  body: ts.Node,
  checker: ts.TypeChecker,
  lookup: SummaryLookup,
): string | undefined {
  for (const ref of findReferences(param, body, checker)) {
    if (ref === declName) continue;
    const direct = directReflectiveUseReason(ref);
    if (direct) return direct;

    const parent = ref.parent;
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.includes(ref as ts.Expression)
    ) {
      const callee = ts.isIdentifier(parent.expression)
        ? checker.getSymbolAtLocation(parent.expression)
        : undefined;
      const summary = callee ? lookup(callee) : undefined;
      const index = parent.arguments!.indexOf(ref as ts.Expression);
      if (summary && index < summary.paramReflects.length && summary.paramReflects[index]) {
        return summary.reflectReasons[index] ?? "passed to a reflective sink";
      }
    }
  }
  return undefined;
}

/**
 * The reason `param` escapes the callee, or undefined if it provably does not.
 * `keys` collects the properties the callee names on it.
 */
function paramLeakReason(
  param: ts.Symbol,
  declName: ts.Identifier,
  body: ts.Node,
  checker: ts.TypeChecker,
  lookup: SummaryLookup,
  keys: { names: Set<string>; open: boolean },
): string | undefined {
  for (const ref of findReferences(param, body, checker)) {
    if (ref === declName) continue;
    const parent = ref.parent;
    const directReflection = directReflectiveUseReason(ref);
    if (directReflection) return directReflection;
    // A closure can outlive the call and read the parameter then.
    if (isInNestedFunction(ref, body)) return "captured by a closure";

    // `param.x` / `param[i]`: a field read or write does not leak param, unless it
    // is the receiver of a method call (this = param) or a delete (shape mutation).
    if (
      (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
      parent.expression === ref
    ) {
      const grand = parent.parent;
      if (
        (ts.isCallExpression(grand) || ts.isNewExpression(grand)) &&
        grand.expression === parent
      ) {
        return "used as a method receiver";
      }
      if (ts.isDeleteExpression(grand)) return "shape mutated by delete";
      if (ts.isPropertyAccessExpression(parent)) keys.names.add(parent.name.text);
      else if (
        ts.isStringLiteral(parent.argumentExpression) ||
        ts.isNumericLiteral(parent.argumentExpression)
      ) {
        keys.names.add(parent.argumentExpression.text);
      } else keys.open = true;
      continue;
    }

    // `return param`
    if (ts.isReturnStatement(parent) && parent.expression === ref) return "returned";

    // `f(param)`: not a leak iff f is a same-module function whose matching
    // parameter provably does not leak.
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.includes(ref as ts.Expression)
    ) {
      const callee = ts.isIdentifier(parent.expression)
        ? checker.getSymbolAtLocation(parent.expression)
        : undefined;
      const summary = callee ? lookup(callee) : undefined;
      const index = parent.arguments!.indexOf(ref as ts.Expression);
      if (summary && index < summary.paramLeaks.length && !summary.paramLeaks[index]) {
        const forwarded = summary.paramKeys[index];
        if (forwarded) for (const name of forwarded) keys.names.add(name);
        else keys.open = true;
        continue;
      }
      if (summary && index < summary.paramReflects.length && summary.paramReflects[index]) {
        return summary.reflectReasons[index] ?? "passed to a reflective sink";
      }
      return "passed to a call that may retain it";
    }

    if (isValueOnlyUse(ref)) continue;
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.right === ref
    ) {
      return "assigned to another binding";
    }
    if (ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) {
      return "aliased into a binding or object";
    }
    return "escapes through an untracked use";
  }
  return undefined;
}

/**
 * Compute leak summaries for function declarations reachable from `sourceFile`.
 *
 * When `program` is supplied (Unit 18+), the lookup crosses module boundaries:
 * a call to an exported function from another source file resolves that file's
 * summaries rather than defaulting to the opaque "leaks" answer. Opaque imports
 * (declaration files, unresolved modules) stay proof-blocked. Without
 * `program` the behavior is identical to the same-module-only Unit 11 baseline.
 */
export function computeSummaries(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  program?: ts.Program,
): Map<ts.Symbol, FunctionSummary> {
  // Per-file memo and cycle guard, shared across the cross-module traversal.
  const fileCache = new Map<ts.SourceFile, Map<ts.Symbol, FunctionSummary>>();
  const fileInProgress = new Set<ts.SourceFile>();
  const root = computeForFile(sourceFile);
  if (!program) return root;

  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || sf.fileName.includes("/node_modules/")) continue;
    computeForFile(sf);
  }
  const aggregate = new Map<ts.Symbol, FunctionSummary>();
  for (const summaries of fileCache.values()) {
    for (const [symbol, summary] of summaries) aggregate.set(symbol, summary);
  }
  return aggregate;

  function computeForFile(sf: ts.SourceFile): Map<ts.Symbol, FunctionSummary> {
    if (fileCache.has(sf)) return fileCache.get(sf)!;
    if (fileInProgress.has(sf)) return new Map(); // cross-file cycle: pessimistic

    fileInProgress.add(sf);
    const declarations: ts.FunctionDeclaration[] = [];
    const collect = (node: ts.Node): void => {
      if (ts.isFunctionDeclaration(node) && node.name && node.body) {
        declarations.push(node);
      }
      node.forEachChild(collect);
    };
    collect(sf);

    const memo = new Map<ts.Symbol, FunctionSummary>();
    const inProgress = new Set<ts.Symbol>(); // within-file recursion cycle guard

    const lookup: SummaryLookup = (fn) => {
      // Resolve import aliases to the original declaration symbol so cross-module
      // look-ups hit the right entry in the file cache. A plain symbol is returned
      // as-is; getAliasedSymbol follows the full alias chain.
      const resolved = (fn.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(fn) : fn;

      if (memo.has(resolved)) return memo.get(resolved);
      if (inProgress.has(resolved)) return undefined; // recursion cycle: pessimistic
      const decl = resolved.valueDeclaration;
      if (!decl || !ts.isFunctionDeclaration(decl) || !decl.body) return undefined;
      // The name must always mean this one body: JavaScript allows a second
      // declaration of the same name and an assignment to it.
      if (resolved.declarations?.length !== 1) return undefined;
      if (writtenSymbols(decl.getSourceFile(), checker).has(resolved)) return undefined;

      const declSf = decl.getSourceFile();
      if (declSf === sf) {
        // Same-module path: compute in the current file's context.
        inProgress.add(resolved);
        const summary = computeOne(decl);
        inProgress.delete(resolved);
        memo.set(resolved, summary);
        return summary;
      }

      // Cross-module path: resolve the callee's source file through the program.
      // Declaration files (.d.ts) and unresolved imports stay opaque.
      if (program && !declSf.isDeclarationFile) {
        const crossMemo = computeForFile(declSf);
        return crossMemo.get(resolved);
      }
      return undefined; // opaque callee: pessimistic (leaks)
    };

    function computeOne(decl: ts.FunctionDeclaration): FunctionSummary {
      const paramLeaks: boolean[] = [];
      const leakReasons: (string | undefined)[] = [];
      const paramReflects: boolean[] = [];
      const reflectReasons: (string | undefined)[] = [];
      const paramKeys: (ReadonlySet<string> | undefined)[] = [];
      // These reach every argument without naming a parameter, or keep the
      // frame alive after the call returns.
      const opaque = opaqueFrameReason(decl);
      for (const param of decl.parameters) {
        const symbol = ts.isIdentifier(param.name)
          ? checker.getSymbolAtLocation(param.name)
          : undefined;
        if (!ts.isIdentifier(param.name) || !symbol || opaque) {
          paramLeaks.push(true);
          leakReasons.push(
            opaque ??
              (ts.isIdentifier(param.name) ? "unresolved parameter" : "non-identifier parameter"),
          );
          paramReflects.push(false);
          reflectReasons.push(undefined);
          paramKeys.push(undefined);
          continue;
        }
        // A later parameter's default value can read this one, so search the
        // whole declaration and not only the body.
        const keys = { names: new Set<string>(), open: false };
        const reflectReason = paramReflectReason(symbol, param.name, decl, checker, lookup);
        const reason = paramLeakReason(symbol, param.name, decl, checker, lookup, keys);
        paramLeaks.push(reason !== undefined);
        leakReasons.push(reason);
        paramReflects.push(reflectReason !== undefined);
        reflectReasons.push(reflectReason);
        paramKeys.push(reason === undefined && !keys.open ? keys.names : undefined);
      }
      return { paramLeaks, leakReasons, paramReflects, reflectReasons, paramKeys };
    }

    for (const decl of declarations) {
      const symbol = checker.getSymbolAtLocation(decl.name!);
      if (symbol) lookup(symbol);
    }

    fileInProgress.delete(sf);
    fileCache.set(sf, memo);
    return memo;
  }
}
