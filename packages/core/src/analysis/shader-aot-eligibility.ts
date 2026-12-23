import * as ts from "typescript";
import type { Artifact } from "../artifact.ts";
import { recordDecision, siteOf } from "../artifact.ts";
import { ProofBuilder } from "./proof.ts";
import { findSlotAssignments } from "./material-slots.ts";

// TSL ahead-of-time shader soundness gate (spec §2). Discovery is structural: the gate
// walks the source for material-slot assignments (`m.colorNode = ...`, `m.positionNode = ...`,
// etc.) using `findSlotAssignments`, then finds the enclosing builder function for each site.
// For each (builder, slot) pair the gate proves, by static analysis, that the shader's
// emitted structure is invariant across every runtime state the program can reach: it may
// depend only on compile-time constants and on values routed through the runtime channels
// (uniform/attribute/texture/varying), never on a runtime-varying value reaching graph-build-
// time control flow. Eligible builders are recorded `applied` (safe to precompile); ineligible
// ones `skipped` with the blocking predicate (they keep the runtime TSL path). A slot
// assignment at module top-level (no enclosing function) is recorded `skipped` with an inline-
// frontier note. No `// @hylo shader` directive is needed or consulted. The gate never transforms.
//
// Scope: catches the primary hazard — a runtime input reaching build-time JS control
// flow — both in the builder body and, interprocedurally, inside helpers the builder calls
// (a runtime arg flowing into a helper that branches on it, or a helper branching on an outer
// mutable, both block). Imports into PROJECT SOURCE are now followed via the checker's alias
// resolution: an imported helper in a sibling module is treated the same as a locally-defined
// one. Constant-bound JS loops still unroll and stay eligible, and a runtime arg through a
// control-flow-free helper stays eligible.
// Residual trust boundary: calls into functions we cannot resolve — methods, dynamic dispatch,
// and imports that resolve into node_modules library code — are not followed. three's TSL ops
// (mix/color/uv/...) are the graph-construction API, not control-flow hazards, and following
// library internals would be both pointless and a false-positive risk. Remaining follow-up:
// the downstream empirical getCacheKey cross-check (spec §2.2).

type ShaderFn = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

function isShaderFn(node: ts.Node): node is ShaderFn {
  return (
    ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
  );
}

// Nearest-enclosing function. A slot assignment inside a nested callback (e.g. forEach(() => { m.colorNode = ... })) is attributed to the callback, not the outer builder, and proved against it. That is conservative (the callback's params are runtime-varying) and still sound, since a value-dependent graph differs by getCacheKey at runtime and simply misses to the fallback.
/** Walk up from `node` to find the nearest enclosing function. */
function enclosingBuilder(node: ts.Node): ShaderFn | undefined {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (isShaderFn(cur)) return cur;
    cur = cur.parent;
  }
  return undefined;
}

/**
 * Walk the source for material-slot assignments and record one `shader-aot-gate`
 * decision per slot assignment (applied = AOT-eligible, skipped = blocked). Each slot
 * assignment is proved independently: only the control flow that GOVERNS that specific
 * assignment (the if/for/while/switch ancestors that actually contain it, up to the
 * builder) is checked, plus data-flow through the assignment's value expression.
 * Sibling control flow that does not contain the assignment is irrelevant and does not
 * block it. Records onto `artifact.decisions`; returns nothing.
 */
export function analyzeShaderAotEligibility(artifact: Artifact): void {
  const checker = artifact.oracle.checker;
  const slots = findSlotAssignments(artifact.sourceFile);

  for (const assignment of slots) {
    const builder = enclosingBuilder(assignment.node);
    const evidence = {
      slot: assignment.slot,
      stage: assignment.stage,
      materialName: assignment.materialName,
    };

    // The build context is the enclosing builder function when there is one, or the module
    // itself when the assignment sits at module top level. A module-scope assignment is the
    // build context proper: the module body runs once, has no parameters, and so carries no
    // runtime-varying value into build-time control flow. We prove it exactly as we prove a
    // builder body, walking governing control flow up to the source file instead of a function.
    const scopeRoot: ts.Node = builder ?? assignment.node.getSourceFile();
    const regionDetail = builder
      ? "material-slot assignment found in builder function"
      : "material-slot assignment found at module scope (the module is the build context)";

    const bindingTime = checkSlotBindingTime(assignment.node, scopeRoot, checker);

    // The decision site is the builder when present, else the assignment itself.
    const site = siteOf(builder ?? assignment.node);

    if (bindingTime.ok) {
      const closure = collectClosure(assignment.node, builder, checker);
      const enumeratedEvidence = {
        ...evidence,
        enumerated: bindingTime.enumerated === true,
        closure,
      };
      const proof = new ProofBuilder()
        .pass("shader-region", regionDetail)
        .pass("graph-inputs-bound", "no runtime input reaches build-time control flow")
        .applied();
      recordDecision(artifact, {
        site,
        optimization: "shader-aot-gate",
        status: "applied",
        reason: bindingTime.enumerated
          ? "shader graph structure is enumerable: each finite branch arm is baked independently"
          : "shader graph structure is invariant across runtime states",
        evidence: enumeratedEvidence,
        proof,
      });
    } else {
      const proof = new ProofBuilder()
        .pass("shader-region", regionDetail)
        .fail("graph-inputs-bound", bindingTime.predicate)
        .blocked(bindingTime.predicate);
      recordDecision(artifact, {
        site,
        optimization: "shader-aot-gate",
        status: "skipped",
        reason: bindingTime.predicate,
        evidence,
        proof,
      });
    }
  }
}

type BindingTime = { ok: true; enumerated?: boolean } | { ok: false; predicate: string };

/**
 * Walk an expression subtree looking for runtime hazards: calls into helpers that
 * have a runtime value reaching their control flow. A ConditionalExpression (ternary)
 * is a "finite-branch" per controlFlowKind — its two arms are each bakeable independently,
 * and getCacheKey selects the taken arm at runtime. The ternary condition therefore does
 * NOT block, regardless of whether it is runtime-varying; only the arms are scanned for
 * further hazards (nested calls into branching helpers, etc.).
 *
 * NOTE: deeply-nested ternaries are finite by AST structure so they remain enumerable at
 * the gate level. The downstream bake-time scheduler should cap variant count (2^depth)
 * and fall back to the runtime path beyond a threshold — that is a bake-cost concern, not
 * a soundness concern at this gate.
 *
 * Returns { blocking, enumerated } where `blocking` is the first blocking predicate found
 * (undefined if the expression is build-time-bound) and `enumerated` is true if at least
 * one runtime ternary was encountered (making the slot value enumerable).
 */
function analyzeExpression(
  expr: ts.Expression,
  runtimeParams: Set<ts.Symbol>,
  checker: ts.TypeChecker,
  visited: Set<ts.Symbol>,
): { blocking: string | undefined; enumerated: boolean } {
  let blocking: string | undefined;
  let enumerated = false;
  function scan(node: ts.Node): void {
    if (blocking) return;
    if (ts.isConditionalExpression(node)) {
      // A ternary is a finite-branch: its arms are each bakeable, runtime selects by
      // getCacheKey. Do NOT block on the condition — scan the arms for deeper hazards.
      const ref = firstRuntimeVarying(node.condition, runtimeParams, checker);
      if (ref) enumerated = true; // runtime condition → this slot is enumerable
      // Scan both arms (whenTrue / whenFalse) for further call hazards, skip re-scanning
      // the condition through forEachChild by visiting arms directly.
      scan(node.whenTrue);
      scan(node.whenFalse);
      return; // do not fall through to forEachChild (condition already handled above)
    }
    if (ts.isElementAccessExpression(node)) {
      // Value-leg element access (rule 4): `arr[idx]`. When the index is runtime-varying and
      // the container is a const set whose elements are statically enumerable (an array/object
      // literal bound to a const), each element is a distinct bakeable arm — a finite enumeration,
      // exactly like an if/switch/ternary. Mark enumerated. When the container is NOT a const set
      // (e.g. a runtime-built object), the gate cannot enumerate the arms; it leaves the decision
      // applied-but-not-enumerated, a single captured arm backstopped by the downstream empirical
      // getCacheKey cross-check (which falls back to the runtime path on a mismatch). That is a
      // true, documented gap, not a false multi-arm claim. Scan the index for deeper hazards.
      const idxRuntime = firstRuntimeVarying(node.argumentExpression, runtimeParams, checker);
      if (idxRuntime && constSetElements(node.expression, checker) !== undefined) {
        enumerated = true;
      }
      // fall through to forEachChild to scan the container/index for nested call hazards.
    }
    if (ts.isCallExpression(node)) {
      const sub = analyzeCall(node, runtimeParams, checker, visited);
      if (sub.enumerated) enumerated = true;
      if (sub.blocking) {
        blocking = sub.blocking;
        return;
      }
    }
    ts.forEachChild(node, scan);
  }
  scan(expr);
  return { blocking, enumerated };
}

/**
 * The statically-enumerable element expressions of a const set, or undefined if `container`
 * is not one. A const set is an identifier bound to a `const` array literal (`[a, b, c]`) or
 * object literal (`{ a, b }`) — a closed, compile-time-known membership. A `let`/`var`, a
 * runtime-built container (`const x = {}` then mutated), a parameter, or anything imported from
 * a library is NOT a const set: the gate cannot enumerate it and must leave it to the backstop.
 */
function constSetElements(
  container: ts.Expression,
  checker: ts.TypeChecker,
): ts.Expression[] | undefined {
  if (!ts.isIdentifier(container)) return undefined;
  const symbol = checker.getSymbolAtLocation(container);
  const decl = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer) return undefined;
  const isConst = (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0;
  if (!isConst) return undefined;
  const init = decl.initializer;
  if (ts.isArrayLiteralExpression(init)) {
    // A spread element makes membership open-ended; refuse to enumerate.
    if (init.elements.some((e) => ts.isSpreadElement(e))) return undefined;
    return [...init.elements];
  }
  if (ts.isObjectLiteralExpression(init)) {
    const values: ts.Expression[] = [];
    for (const prop of init.properties) {
      if (ts.isPropertyAssignment(prop)) values.push(prop.initializer);
      else if (ts.isShorthandPropertyAssignment(prop)) values.push(prop.name);
      else return undefined; // spread / method / accessor → not statically enumerable
    }
    return values;
  }
  return undefined;
}

/**
 * Prove a single slot assignment binding-time-stable. Two checks:
 * (1) Every control-flow construct that GOVERNS the assignment (an if/for/while/switch/
 *     conditional ancestor that actually contains the assignment in its body/consequent/
 *     alternate, not just a sibling) is checked per its kind:
 *     - if / switch: ENUMERABLE — a finite number of arms, each baked independently and
 *       selected by getCacheKey at runtime. Non-blocking; sets `enumerated = true`.
 *     - for / for-of / for-in / while / do: LOOP — potentially unbounded number of
 *       distinct shader graphs. Blocks if the loop condition is runtime-varying.
 *     - conditional expression (ternary): handled by check (2) (value-expression leg).
 * (2) Any calls in the assignment's value expression must resolve to binding-time-stable
 *     helpers (interprocedural data-flow via `analyzeExpression` → `analyzeCall` → `analyzeFunction`).
 *
 * Sibling control flow — branches in the builder that do not contain the assignment —
 * is irrelevant and never blocks.
 */
function checkSlotBindingTime(
  assignment: ts.BinaryExpression,
  scopeRoot: ts.Node,
  checker: ts.TypeChecker,
): BindingTime {
  // The build context's runtime-varying inputs. A builder function contributes its
  // parameters; the module scope contributes none (it runs once, parameterless).
  const runtimeParams = isShaderFn(scopeRoot)
    ? paramSymbolsOf(scopeRoot, checker)
    : new Set<ts.Symbol>();
  let enumerated = false;

  // (1) Walk parents from the assignment up to the scope root (builder or source file),
  // checking only the control-flow constructs that GOVERN this node (i.e. the node is in
  // the controlled body, not in the condition/expression/init itself).
  let node: ts.Node = assignment;
  while (node && node !== scopeRoot) {
    const parent = node.parent;
    if (!parent) break;

    const kind = controlFlowKind(parent);
    if (kind === "finite-branch") {
      // if/switch: finite arms, each baked independently → enumerable, non-blocking.
      // ConditionalExpression (ternary): not handled here — the value-expression leg (2)
      // catches a runtime ternary in the RHS. A ternary governing a slot assignment in its
      // whenTrue/whenFalse branch is structurally equivalent to an if-arm; for now we treat
      // it as the value-expression path already does. Preserve current behavior: only set
      // enumerated for if/switch (ternary governing-body case is not currently reached here
      // because a ternary's arms are expressions, not statements containing assignments).
      if (ts.isIfStatement(parent)) {
        const isGoverned = node === parent.thenStatement || node === parent.elseStatement;
        if (isGoverned) enumerated = true;
      } else if (ts.isSwitchStatement(parent)) {
        const isGoverned = node === parent.caseBlock;
        if (isGoverned) enumerated = true;
      }
      // ConditionalExpression falls through: no governing-body check needed (see comment above).
    } else if (kind === "loop") {
      // Potentially unbounded: block if the loop condition is runtime-varying.
      const loop = loopParts(parent);
      if (loop && node === loop.statement && loop.condition) {
        const ref = firstRuntimeVarying(loop.condition, runtimeParams, checker);
        if (ref) {
          // Rule 2: condition-gates-execution-not-structure. A counting for-loop whose bound is
          // runtime (e.g. `for (let i = 0; i < meshes.length; i++)`) gates HOW MANY times the
          // assignment runs, not WHAT graph it builds. When the assigned value is invariant —
          // it references neither this loop's induction variable nor any runtime-varying value —
          // every iteration bakes the same graph, so a single bake covers all of them and the
          // loop is non-blocking. Soundness: this holds only when nothing from the condition or
          // the index flows into the VALUE's structure; if it does, each iteration differs and
          // we fall through to block. Restricted to ForStatement (a genuine counting loop): a
          // while/for-of/for-in carries no such execution-count-only guarantee and still blocks.
          if (
            ts.isForStatement(parent) &&
            valueIsLoopInvariant(assignment.right, parent, checker)
          ) {
            // execution-count-only: invariant graph, do not block. Continue the upward walk.
          } else {
            return {
              ok: false,
              predicate: `shader slot assignment is governed by runtime value '${ref}' reaching build-time control flow`,
            };
          }
        }
      }
    }

    node = parent;
    if (node === scopeRoot) break;
  }

  // (2) Value-expression data-flow: follow calls in the RHS; ternaries are enumerable
  // (finite-branch — each arm is baked independently, getCacheKey selects at runtime).
  const { blocking, enumerated: valueEnumerated } = analyzeExpression(
    assignment.right,
    runtimeParams,
    checker,
    new Set(),
  );
  if (blocking) return { ok: false, predicate: blocking };
  return { ok: true, enumerated: enumerated || valueEnumerated };
}

/**
 * Rule 2 soundness predicate. The value `expr` assigned inside `forStmt` is loop-invariant
 * exactly when nothing that varies PER ITERATION reaches its structure. What varies per
 * iteration is precisely the loop's own induction state: the variable(s) bound in the loop
 * initializer (`let i = 0, j = ...`). Runtime params do not vary across the loop — they hold
 * one value for the whole build and route through the uniform/attribute channels, so they do
 * not differentiate the per-iteration graph (and the RHS data-flow check in step 2 still
 * validates them independently). Therefore the only thing that makes the per-iteration graph
 * differ, and the only thing this predicate guards, is an induction variable reaching the
 * value's structure. If one does, each iteration builds a different graph and the loop is NOT
 * execution-count-only — the caller must block.
 */
function valueIsLoopInvariant(
  expr: ts.Expression,
  forStmt: ts.ForStatement,
  checker: ts.TypeChecker,
): boolean {
  // Symbols introduced by this loop's initializer (let i = 0, j = ...).
  const inductionSymbols = new Set<ts.Symbol>();
  const init = forStmt.initializer;
  if (init && ts.isVariableDeclarationList(init)) {
    for (const d of init.declarations) {
      if (ts.isIdentifier(d.name)) {
        const sym = checker.getSymbolAtLocation(d.name);
        if (sym) inductionSymbols.add(sym);
      }
    }
  }
  if (inductionSymbols.size === 0) return false; // no recognizable induction state: be conservative.

  // An explicit reference to an induction variable makes the graph index-dependent.
  let usesInduction = false;
  const walk = (n: ts.Node): void => {
    if (usesInduction) return;
    if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
      const sym = checker.getSymbolAtLocation(n);
      if (sym && inductionSymbols.has(sym)) {
        usesInduction = true;
        return;
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(expr);
  return !usesInduction;
}

function paramSymbolsOf(fn: ShaderFn, checker: ts.TypeChecker): Set<ts.Symbol> {
  const syms = new Set<ts.Symbol>();
  for (const param of fn.parameters) {
    if (ts.isIdentifier(param.name)) {
      const symbol = checker.getSymbolAtLocation(param.name);
      if (symbol) syms.add(symbol);
    }
  }
  return syms;
}

/** Result of an interprocedural body scan: the first blocking predicate (undefined if the
 *  function and all it transitively calls are build-time-bound), and whether a runtime-varying
 *  FINITE branch was encountered (making the slot value enumerable). */
type FnAnalysis = { blocking: string | undefined; enumerated: boolean };

/**
 * Scan one function body for a runtime-varying value reaching control flow, following
 * calls into resolvable helpers. `runtimeParams` is the set of this function's
 * parameter symbols that carry a runtime value; `visited` guards against recursion.
 *
 * Helper-branch consistency (rule 3): a finite branch (if/switch/ternary) on a runtime arg is
 * ENUMERABLE — finitely many arms, each bakeable independently, getCacheKey selects at runtime —
 * exactly as a governing branch or a value ternary already is. It does NOT block; it sets
 * `enumerated`. Only a LOOP (for/for-of/for-in/while/do) on a runtime-varying condition blocks,
 * because the number of distinct graphs is unbounded. This unifies the interprocedural path with
 * the inline one: a helper branching on a runtime arg is treated like an inline branch.
 */
function analyzeFunction(
  fn: ShaderFn,
  runtimeParams: ReadonlySet<ts.Symbol>,
  checker: ts.TypeChecker,
  visited: Set<ts.Symbol>,
): FnAnalysis {
  if (!fn.body) return { blocking: undefined, enumerated: false };
  let blocking: string | undefined;
  let enumerated = false;
  const scan = (node: ts.Node): void => {
    if (blocking) return;

    const kind = controlFlowKind(node);
    if (kind) {
      const condition = controlFlowCondition(node);
      const ref = condition ? firstRuntimeVarying(condition, runtimeParams, checker) : undefined;
      if (ref) {
        if (kind === "finite-branch") {
          // Finite arms on a runtime condition: enumerable, not blocking.
          enumerated = true;
        } else {
          // Loop on a runtime condition: unbounded number of distinct graphs → block.
          blocking = `shader structure depends on runtime value '${ref}' reaching build-time control flow`;
          return;
        }
      }
    }

    if (ts.isCallExpression(node)) {
      const sub = analyzeCall(node, runtimeParams, checker, visited);
      if (sub.enumerated) enumerated = true;
      if (sub.blocking) {
        blocking = sub.blocking;
        return;
      }
    }

    ts.forEachChild(node, scan);
  };
  scan(fn.body);
  return { blocking, enumerated };
}

/** Follow a call into a resolvable function, propagating runtime-varying args. */
function analyzeCall(
  call: ts.CallExpression,
  callerRuntimeParams: ReadonlySet<ts.Symbol>,
  checker: ts.TypeChecker,
  visited: Set<ts.Symbol>,
): FnAnalysis {
  const callee = resolveFunction(call.expression, checker);
  if (!callee) return { blocking: undefined, enumerated: false }; // unresolved / node_modules — outside the trust boundary
  const symbol = checker.getSymbolAtLocation(callee.fn.name ?? call.expression);
  if (symbol) {
    if (visited.has(symbol)) return { blocking: undefined, enumerated: false }; // recursion / already analyzed
    visited.add(symbol);
  }

  // A callee parameter is runtime-varying exactly when its argument is runtime-varying here.
  const calleeRuntimeParams = new Set<ts.Symbol>();
  callee.fn.parameters.forEach((param, i) => {
    if (!ts.isIdentifier(param.name)) return;
    const arg = call.arguments[i];
    if (arg && firstRuntimeVarying(arg, callerRuntimeParams, checker)) {
      const psym = checker.getSymbolAtLocation(param.name);
      if (psym) calleeRuntimeParams.add(psym);
    }
  });
  return analyzeFunction(callee.fn, calleeRuntimeParams, checker, visited);
}

/** Resolve a call target to a function declaration we should analyze: a local or
 * imported-project-source function (followed via the checker's alias resolution).
 * Imports into node_modules are NOT followed — three's TSL ops (mix/color/uv/...) are the
 * graph-construction API, not control-flow hazards on the builder's runtime state, and following
 * library internals would be both pointless and a false-positive risk. Methods and dynamic
 * dispatch remain unresolved (the residual boundary). */
function resolveFunction(
  expr: ts.Expression,
  checker: ts.TypeChecker,
): { fn: ShaderFn } | undefined {
  if (!ts.isIdentifier(expr)) return undefined;
  let symbol = checker.getSymbolAtLocation(expr);
  if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
    symbol = checker.getAliasedSymbol(symbol); // follow the import to the real declaration
  }
  const decl = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  if (!decl) return undefined;
  // Library boundary: do not follow into node_modules.
  if (decl.getSourceFile().fileName.includes("/node_modules/")) return undefined;
  if (ts.isFunctionDeclaration(decl) && decl.body) return { fn: decl };
  if (ts.isVariableDeclaration(decl) && decl.initializer) {
    const init = decl.initializer;
    if ((ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && init.body)
      return { fn: init };
  }
  return undefined;
}

/** Classify a control-flow construct for AOT determinacy:
 *  - "finite-branch": if/switch/ternary — finitely many arms, each bakeable independently,
 *    runtime selects by getCacheKey. Enumerable, never blocks.
 *  - "loop": for/for-of/for-in/while/do — potentially unbounded; blocks on a runtime/unbounded
 *    condition (a const-bounded loop stays eligible via the induction handling).
 *  - undefined: not a control-flow construct. */
type ControlFlowKind = "finite-branch" | "loop";
function controlFlowKind(node: ts.Node): ControlFlowKind | undefined {
  if (ts.isIfStatement(node) || ts.isSwitchStatement(node) || ts.isConditionalExpression(node))
    return "finite-branch";
  if (
    ts.isForStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node)
  )
    return "loop";
  return undefined;
}

/** Extract the governed statement and loop condition from a loop construct (the node must
 *  be a loop as determined by controlFlowKind === "loop"), preserving the original per-type
 *  extraction used in the inline walk. Returns undefined for non-loop nodes. */
function loopParts(
  node: ts.Node,
): { statement: ts.Statement; condition: ts.Expression | undefined } | undefined {
  if (ts.isForStatement(node))
    return { statement: node.statement, condition: node.condition ?? undefined };
  if (ts.isForInStatement(node)) return { statement: node.statement, condition: node.expression };
  if (ts.isForOfStatement(node)) return { statement: node.statement, condition: node.expression };
  if (ts.isWhileStatement(node)) return { statement: node.statement, condition: node.expression };
  if (ts.isDoStatement(node)) return { statement: node.statement, condition: node.expression };
  return undefined;
}

/** The controlling expression of a JS control-flow construct, or undefined. */
function controlFlowCondition(node: ts.Node): ts.Expression | undefined {
  if (ts.isIfStatement(node)) return node.expression;
  if (ts.isConditionalExpression(node)) return node.condition;
  if (ts.isWhileStatement(node) || ts.isDoStatement(node)) return node.expression;
  if (ts.isSwitchStatement(node)) return node.expression;
  if (ts.isForStatement(node)) return node.condition ?? undefined;
  if (ts.isForOfStatement(node) || ts.isForInStatement(node)) return node.expression;
  return undefined;
}

/** The name of the first runtime-varying value referenced within `expr`, or undefined. */
function firstRuntimeVarying(
  expr: ts.Expression,
  runtimeParams: ReadonlySet<ts.Symbol>,
  checker: ts.TypeChecker,
): string | undefined {
  let found: string | undefined;
  const walk = (node: ts.Node): void => {
    if (found) return;
    // Only value references; skip the member name in `a.b` (b is not a binding).
    if (
      ts.isIdentifier(node) &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    ) {
      if (isRuntimeVarying(node, runtimeParams, checker)) {
        found = node.text;
        return;
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(expr);
  return found;
}

function isRuntimeVarying(
  id: ts.Identifier,
  runtimeParams: ReadonlySet<ts.Symbol>,
  checker: ts.TypeChecker,
): boolean {
  const symbol = checker.getSymbolAtLocation(id);
  if (!symbol) return true; // unresolved -> conservative
  if (runtimeParams.has(symbol)) return true;
  const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (!decl) return true;
  // A parameter not in the runtime set is build-time-bound (e.g. a callee parameter whose
  // argument is a compile-time constant); a runtime one was already caught above.
  if (ts.isParameter(decl)) return false;
  if (ts.isVariableDeclaration(decl)) {
    if (isLoopInductionVariable(decl)) return false; // bounded by the loop -> determinable
    const isConst = (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0;
    if (isConst && decl.initializer && isCompileTimeConstant(decl.initializer, checker, 0)) {
      return false;
    }
    return true; // let/var, or a const not bound to a compile-time constant
  }
  // function/import/enum/etc. references in a condition: conservatively runtime-varying.
  return true;
}

/** A variable declared in the initializer of a for / for-of / for-in loop. */
function isLoopInductionVariable(decl: ts.VariableDeclaration): boolean {
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list)) return false;
  const owner = list.parent;
  return ts.isForStatement(owner) || ts.isForOfStatement(owner) || ts.isForInStatement(owner);
}

/** A conservative compile-time-constant check over literals and const-folded refs. */
function isCompileTimeConstant(
  expr: ts.Expression,
  checker: ts.TypeChecker,
  depth: number,
): boolean {
  if (depth > 6) return false;
  if (
    ts.isNumericLiteral(expr) ||
    ts.isStringLiteral(expr) ||
    ts.isNoSubstitutionTemplateLiteral(expr) ||
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isParenthesizedExpression(expr))
    return isCompileTimeConstant(expr.expression, checker, depth + 1);
  if (ts.isPrefixUnaryExpression(expr))
    return isCompileTimeConstant(expr.operand, checker, depth + 1);
  if (ts.isBinaryExpression(expr)) {
    if (expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) return false;
    return (
      isCompileTimeConstant(expr.left, checker, depth + 1) &&
      isCompileTimeConstant(expr.right, checker, depth + 1)
    );
  }
  if (ts.isIdentifier(expr)) {
    const symbol = checker.getSymbolAtLocation(expr);
    const decl = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer) {
      const isConst = (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0;
      return isConst && isCompileTimeConstant(decl.initializer, checker, depth + 1);
    }
    return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Determinate closure (the U2 slicer contract).
//
// On an APPLIED slot, `evidence.closure` is the determinate slice the gate proved: the
// set of project-source declarations the slot's value transitively depends on. The slicer
// (U2) emits an isolated module from exactly this set instead of re-walking the AST itself,
// so the slice IS the gate's proven closure, one source of truth. Each entry is serializable
// ({ file, pos, end, text }) so it survives the JSON worklist boundary.
// ---------------------------------------------------------------------------

/** One determinate declaration in a slot's proven closure. Serializable across the worklist. */
export interface ClosureDecl {
  /** Absolute source file the declaration lives in. */
  readonly file: string;
  /** Start offset of the captured declaration text in that file. */
  readonly pos: number;
  /** End offset (exclusive). */
  readonly end: number;
  /** The verbatim declaration text [pos, end). */
  readonly text: string;
}

/** An ambient declaration — one carrying the `declare` modifier, or a function/variable with no
 *  implementation — is a host-provided runtime channel, not a determinate dependency the slice
 *  must reproduce. The runtime channels (uniform/attribute/texture/...) cover it; it is the trust
 *  boundary, same as a node_modules import, and is excluded from the closure. */
function isAmbientDeclaration(decl: ts.Declaration): boolean {
  const combined = ts.getCombinedModifierFlags(decl);
  if ((combined & ts.ModifierFlags.Ambient) !== 0) return true;
  // A function declaration without a body is ambient (`declare function f(): void;`).
  if (ts.isFunctionDeclaration(decl) && !decl.body) return true;
  return false;
}

/** The statement-level node we serialize for a declaration, plus its source file. A variable
 *  declaration is captured as its whole statement (`const a = ...;`) so the slice is valid
 *  standalone; a function/import is captured as itself. */
function closureCaptureNode(decl: ts.Declaration): ts.Node | undefined {
  if (ts.isVariableDeclaration(decl)) {
    // Climb to the VariableStatement so the captured text is a complete statement.
    const list = decl.parent;
    if (
      list &&
      ts.isVariableDeclarationList(list) &&
      list.parent &&
      ts.isVariableStatement(list.parent)
    ) {
      return list.parent;
    }
    return decl;
  }
  if (ts.isFunctionDeclaration(decl)) return decl;
  if (ts.isImportSpecifier(decl) || ts.isImportClause(decl) || ts.isNamespaceImport(decl)) {
    // Capture the whole import declaration that brings the name into scope.
    let cur: ts.Node | undefined = decl;
    while (cur && !ts.isImportDeclaration(cur)) cur = cur.parent;
    return cur;
  }
  return undefined;
}

/** The declaration node the slicer must reproduce and export for a builder. A function declaration
 *  is its own declaration; an arrow / function expression is reproduced via its enclosing variable
 *  declaration (`const build = () => {...}`). Returns undefined for shapes the slicer cannot name. */
function builderDeclarationOf(builder: ShaderFn): ts.Declaration | undefined {
  if (ts.isFunctionDeclaration(builder)) return builder;
  if (ts.isVariableDeclaration(builder.parent)) return builder.parent;
  return undefined;
}

/**
 * Collect the determinate declaration set the slice must reproduce, scoped to project source
 * (node_modules and ambient lib declarations are the trust boundary the runtime channels cover, so
 * they are not part of the slice). The slice's unit is the BUILDER, not the bare slot value: when
 * the assignment sits in a builder function the closure carries the builder's own declaration (the
 * slicer emits and exports it) plus every higher-scope declaration its body transitively references
 * (imports, module-level helpers and consts). Declarations lexically inside the builder are already
 * part of the builder's captured text, so they are not emitted standalone (that would duplicate them
 * and dangle their builder-local scope at module level). At module scope there is no builder to
 * slice, so the closure is seeded from the slot value's RHS, the determinate expression the gate
 * proved. BFS over identifier references; each project-source declaration is captured and its own
 * body/initializer enqueued, so the closure is transitive. De-duplicated by (file,pos); bounded so a
 * pathological graph cannot run away.
 */
function collectClosure(
  assignment: ts.BinaryExpression,
  builder: ShaderFn | undefined,
  checker: ts.TypeChecker,
): ClosureDecl[] {
  const out: ClosureDecl[] = [];
  const seenDecl = new Set<ts.Declaration>();
  const seenKey = new Set<string>();

  // A declaration lexically inside the builder is already reproduced by the builder's own captured
  // text; capturing it standalone would duplicate it and reference builder-local scope at module
  // level. The builder declaration itself is seeded explicitly below and is not "inside" itself.
  const insideBuilder = (decl: ts.Declaration): boolean => {
    if (!builder) return false;
    let cur: ts.Node | undefined = decl.parent;
    while (cur) {
      if (cur === builder) return true;
      cur = cur.parent;
    }
    return false;
  };

  // Worklist of subtrees whose identifier references we still need to resolve.
  const work: ts.Node[] = [];
  let budget = 2000; // node-visit cap; the slice is small in practice.

  const enqueueDecl = (decl: ts.Declaration): void => {
    if (seenDecl.has(decl)) return;
    seenDecl.add(decl);
    const sf = decl.getSourceFile();
    if (sf.fileName.includes("/node_modules/") || sf.isDeclarationFile) return; // trust boundary
    if (isAmbientDeclaration(decl)) return; // `declare`d host channel (e.g. uniform/texture): not determinate slice
    if (insideBuilder(decl)) return; // already inside the builder's captured text
    const capture = closureCaptureNode(decl);
    if (!capture) return;
    const captureSf = capture.getSourceFile();
    const pos = capture.getStart(captureSf);
    const end = capture.getEnd();
    const key = `${captureSf.fileName}:${pos}:${end}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    out.push({ file: captureSf.fileName, pos, end, text: captureSf.text.slice(pos, end) });
    // Recurse into the declaration's own dependencies (initializer / function body / import is a leaf).
    if (ts.isVariableDeclaration(decl) && decl.initializer) work.push(decl.initializer);
    else if (ts.isFunctionDeclaration(decl) && decl.body) work.push(decl.body);
  };

  // Seed. With a builder, capture the builder declaration (the slice root the slicer exports) and
  // let enqueueDecl enqueue its body, so the BFS reaches every higher-scope decl the body needs. If
  // the builder shape cannot be named, fall back to the slot value's RHS. At module scope, seed from
  // the RHS directly: there is no builder to slice, only the determinate value the gate proved.
  const builderDecl = builder ? builderDeclarationOf(builder) : undefined;
  if (builderDecl) enqueueDecl(builderDecl);
  else work.push(assignment.right);

  while (work.length > 0 && budget > 0) {
    const node = work.shift()!;
    const walk = (n: ts.Node): void => {
      if (budget-- <= 0) return;
      if (
        ts.isIdentifier(n) &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) // skip member names
      ) {
        let symbol = checker.getSymbolAtLocation(n);
        if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
          // Capture the import binding itself, then follow the alias to the real declaration.
          const aliasDecl = symbol.declarations?.[0];
          if (aliasDecl) enqueueDecl(aliasDecl);
          symbol = checker.getAliasedSymbol(symbol);
        }
        const decl = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
        if (decl) {
          // Parameters and loop-induction variables are bound by their own scope, not part
          // of the determinate slice; everything else that resolves to project source is.
          if (
            !ts.isParameter(decl) &&
            !(ts.isVariableDeclaration(decl) && isLoopInductionVariable(decl))
          ) {
            const sf = decl.getSourceFile();
            if (
              !sf.fileName.includes("/node_modules/") &&
              !sf.isDeclarationFile &&
              sf.fileName !== "<unknown>"
            ) {
              // Only capture declarations the slice actually needs to reproduce (decls that
              // carry a value: vars, functions, imports). Class/enum/etc. are reached via the
              // same path and captured when they have a serializable statement form.
              enqueueDecl(decl);
            }
          }
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(node);
  }

  // Stable order by (file, pos) so the slice and any snapshot are deterministic.
  out.sort((a, b) => (a.file === b.file ? a.pos - b.pos : a.file < b.file ? -1 : 1));
  return out;
}
