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
  OBJECT_PROTOTYPE_KEYS,
  outerReferenceExpression,
  unchangedSince,
} from "../analysis/references.ts";
import { getAssertions } from "../analysis/assert.ts";
import { isProvablyPure } from "../analysis/purity.ts";
import { type Assumptions, isLetList, isLexicalList } from "../analysis/evidence.ts";
import { ProofBuilder } from "../analysis/proof.ts";
import { asPlainObjectLiteral } from "../analysis/field-state.ts";
import { isInsideNoTransform, isNoTransformRoot } from "../analysis/no-transform.ts";
import { buildCandidateIndex, type ObjectAllocationCandidate } from "../analysis/candidates.ts";
import {
  objectAllocationProfitability,
  rankByProfitability,
  type ProfitabilityScore,
} from "../analysis/profitability.ts";

// Scratch elision, the allocation analysis from spec 11.1, across the four-tier
// safety ladder (spec 10).
//
// A temporary object whose only uses are reads and writes of its own static
// properties has no observable identity and no observable reflective footprint:
// it never escapes, it is never enumerated, spread, or `in`-tested. Such an object
// is not needed at all. We scalar-replace it: each field becomes a plain local and
// the allocation disappears. On a hot loop this removes the per-iteration nursery
// churn that pulls young-generation GC into the frame; on no-JIT Hermes it is the
// only thing doing that work.
//
// Soundness (9.1): scalar replacement RENAMES, it does not move or elide. Each
// property initializer is evaluated exactly once, at the same program point and in
// the same order; each field read or write becomes the matching scalar read or
// write. So side effects and evaluation order are preserved bit-for-bit, which is
// why purity is NOT a precondition here (purity gates transforms that move or
// elide; this one does neither). The only things that must hold are non-escape and
// non-observation, and those are exactly what "every use is a static-property
// access, never deleted, never called as a method" already guarantees.
//
// Tiers:
//   1. Prove and apply: a non-empty object literal whose uses are all clean.
//   2. Pattern and apply: the same, recognized through an empty `{}` (or `{} as T`)
//      built up field by field, or a literal with extra field writes.
//   3. Assert and apply: a per-iteration allocation that escapes (to a call) where
//      the developer asserts reuse with `@hylo`; the hoist-to-scratch transform is
//      deferred, so the assertion is recorded and the lint is suppressed.
//   4. Lint: a per-iteration allocation that escapes and is not asserted becomes a
//      `skipped` decision with the precise reason, for the project-3 linter.

interface Replacement {
  readonly statement: ts.Statement;
  readonly symbol: ts.Symbol;
  readonly keys: readonly string[];
  readonly literalInits: ReadonlyMap<string, ts.Expression>;
  readonly keyToScalar: ReadonlyMap<string, string>;
  readonly keyToPropertyName: ReadonlyMap<string, ts.PropertyName>;
  readonly tier: 1 | 2;
  readonly profitability: ProfitabilityScore;
}

interface LintResidue {
  readonly statement: ts.Statement;
  /** The exact predicate that blocked scalar replacement. */
  readonly blockingPredicate: string;
  readonly inLoop: boolean;
  readonly asserted: boolean;
  readonly profitability: ProfitabilityScore;
}

interface TupleReplacement {
  readonly statement: ts.Statement;
  readonly symbol: ts.Symbol;
  readonly length: number;
  readonly elements: readonly ts.Expression[];
  readonly indexToScalar: ReadonlyMap<number, string>;
  readonly profitability: ProfitabilityScore;
}

interface TupleResidue {
  readonly statement: ts.Statement;
  readonly blockingPredicate: string;
  readonly inLoop: boolean;
  readonly profitability: ProfitabilityScore;
}

interface UseClassification {
  readonly replaceable: boolean;
  readonly accessedKeys: string[];
  readonly badReason?: string;
}

interface TupleUseClassification {
  readonly replaceable: boolean;
  readonly accessedIndices: readonly number[];
  readonly readsLength: boolean;
  readonly badReason?: string;
}

function staticElementKey(expr: ts.Expression): string | undefined {
  return ts.isStringLiteral(expr) || ts.isNumericLiteral(expr) ? expr.text : undefined;
}

/** Classify every use of the local: clean static-property access, or a blocker. */
function classifyUses(
  symbol: ts.Symbol,
  container: ts.Node,
  declName: ts.Identifier,
  allocationName: ts.Identifier,
  allocationStart: number,
  checker: ts.TypeChecker,
): UseClassification {
  const accessedKeys: string[] = [];
  const seen = new Set<string>();
  for (const ref of findReferences(symbol, container, checker)) {
    if (ref === declName) continue;
    if (ref === allocationName) continue;
    if (ref.getStart() < allocationStart) {
      return {
        replaceable: false,
        accessedKeys,
        badReason: "object field used before split construction assignment",
      };
    }
    const parent = ref.parent;

    if (ts.isElementAccessExpression(parent) && parent.expression === ref) {
      const key = staticElementKey(parent.argumentExpression);
      if (key === undefined) {
        return { replaceable: false, accessedKeys, badReason: "dynamic property access" };
      }
      const reference = outerReferenceExpression(parent);
      const grand = reference.parent;
      if (ts.isDeleteExpression(grand)) {
        return { replaceable: false, accessedKeys, badReason: "shape mutated by delete" };
      }
      if (
        (ts.isCallExpression(grand) || ts.isNewExpression(grand)) &&
        grand.expression === reference
      ) {
        return { replaceable: false, accessedKeys, badReason: "called as a method (this-binding)" };
      }
      if (ts.isTaggedTemplateExpression(grand) && grand.tag === reference) {
        return { replaceable: false, accessedKeys, badReason: "used as a template tag" };
      }
      if (namesAssignedFunction(reference)) {
        return { replaceable: false, accessedKeys, badReason: FUNCTION_NAME_REASON };
      }
      if (!seen.has(key)) {
        seen.add(key);
        accessedKeys.push(key);
      }
      continue;
    }
    if (!ts.isPropertyAccessExpression(parent) || parent.expression !== ref) {
      return {
        replaceable: false,
        accessedKeys,
        badReason: escapeReason(ref),
      };
    }
    // `parent` is `local.key`.
    const reference = outerReferenceExpression(parent);
    const grand = reference.parent;
    if (ts.isDeleteExpression(grand)) {
      return { replaceable: false, accessedKeys, badReason: "shape mutated by delete" };
    }
    if (
      (ts.isCallExpression(grand) || ts.isNewExpression(grand)) &&
      grand.expression === reference
    ) {
      return { replaceable: false, accessedKeys, badReason: "called as a method (this-binding)" };
    }
    if (ts.isTaggedTemplateExpression(grand) && grand.tag === reference) {
      return { replaceable: false, accessedKeys, badReason: "used as a template tag" };
    }
    if (namesAssignedFunction(reference)) {
      return { replaceable: false, accessedKeys, badReason: FUNCTION_NAME_REASON };
    }
    const key = parent.name.text;
    if (!seen.has(key)) {
      seen.add(key);
      accessedKeys.push(key);
    }
  }
  return { replaceable: true, accessedKeys };
}

const FUNCTION_NAME_REASON =
  "a field holds an anonymous function that would take the scalar's name";

/** `o.f = () => 1` leaves the function unnamed. `f = () => 1` names it `f`. */
function namesAssignedFunction(target: ts.Expression): boolean {
  const assignment = target.parent;
  return (
    ts.isBinaryExpression(assignment) &&
    assignment.left === target &&
    (assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
      assignment.operatorToken.kind === ts.SyntaxKind.BarBarEqualsToken ||
      assignment.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
      assignment.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken) &&
    isAnonymousFunctionDefinition(assignment.right)
  );
}

/** A human reason for why a non-member-access use makes the object escape. */
function escapeReason(ref: ts.Node): string {
  const parent = ref.parent;
  if (ts.isReturnStatement(parent)) return "escapes via return";
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    return "escapes via a call argument";
  }
  if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) {
    return "escapes via spread";
  }
  if (ts.isForInStatement(parent)) return "reflectively observed by for-in";
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InKeyword) {
    return "reflectively observed by the in operator";
  }
  if (ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) {
    return "escapes by being aliased to another binding";
  }
  return "escapes through a use that is not a property access";
}

function stableBindingStatementFor(
  allocation: ObjectAllocationCandidate,
): ScratchAllocation | undefined {
  const declaration = allocation.declaration;
  if (!declaration) return undefined;
  const list = declaration.parent;
  // A `using` declaration disposes the object, so the object must exist.
  if (!isLexicalList(list)) return undefined;
  if (list.declarations.length !== 1) return undefined;
  const statement = list.parent;
  if (!ts.isVariableStatement(statement) || !ts.isIdentifier(declaration.name)) return undefined;
  return {
    statement,
    declaration,
    allocationName: declaration.name,
    ...(declaration.initializer && { initializer: declaration.initializer }),
  };
}

interface ScratchAllocation {
  readonly statement: ts.Statement;
  readonly declaration: ts.VariableDeclaration;
  readonly allocationName: ts.Identifier;
  readonly initializer?: ts.Expression;
}

function splitAssignmentFor(allocation: ObjectAllocationCandidate): ScratchAllocation | undefined {
  if (allocation.declaration) return undefined;
  let current: ts.Expression = allocation.node;
  while (
    current.parent &&
    (ts.isAsExpression(current.parent) ||
      ts.isSatisfiesExpression(current.parent) ||
      ts.isParenthesizedExpression(current.parent) ||
      ts.isNonNullExpression(current.parent))
  ) {
    current = current.parent;
  }
  const assignment = current.parent;
  if (!assignment) return undefined;
  if (
    !ts.isBinaryExpression(assignment) ||
    assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    assignment.right !== current ||
    !ts.isIdentifier(assignment.left) ||
    !ts.isExpressionStatement(assignment.parent)
  ) {
    return undefined;
  }
  const symbol = allocation.symbol;
  const declaration = symbol?.declarations?.find(
    (decl): decl is ts.VariableDeclaration =>
      ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name),
  );
  if (!declaration) return undefined;
  const list = declaration.parent;
  if (!isLetList(list)) return undefined;
  if (list.declarations.length !== 1) return undefined;
  if (declaration.initializer) return undefined;
  if (declaration.getStart() > assignment.parent.getStart()) return undefined;
  if (enclosingScope(declaration) !== enclosingScope(assignment.parent)) return undefined;
  // The scalars are declared where the assignment stands. Only in the block
  // of the original declaration are they in scope for every use.
  if (list.parent.parent !== assignment.parent.parent) return undefined;
  return {
    statement: assignment.parent,
    declaration,
    allocationName: assignment.left,
    initializer: assignment.right,
  };
}

function scratchAllocationFor(
  allocation: ObjectAllocationCandidate,
): ScratchAllocation | undefined {
  return stableBindingStatementFor(allocation) ?? splitAssignmentFor(allocation);
}

function collectIdentifierNames(scope: ts.Node): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text);
    node.forEachChild(visit);
  };
  visit(scope);
  return names;
}

function scalarSuffix(key: string): string {
  const suffix = key.replace(/[^A-Za-z0-9_$]/g, "_");
  if (suffix.length === 0) return "field";
  return /^[A-Za-z_$]/.test(suffix) ? suffix : `_${suffix}`;
}

function reserveName(preferred: string, used: Set<string>): string {
  let name = preferred;
  let suffix = 1;
  while (used.has(name)) {
    name = `${preferred}_${suffix++}`;
  }
  used.add(name);
  return name;
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function tupleElements(node: ts.Expression): readonly ts.Expression[] | undefined {
  const array = unwrapExpression(node);
  if (!ts.isArrayLiteralExpression(array)) return undefined;
  const elements: ts.Expression[] = [];
  for (const element of array.elements) {
    if (ts.isSpreadElement(element) || ts.isOmittedExpression(element)) return undefined;
    // An array element is unnamed, but a variable initializer takes the variable's name.
    if (isAnonymousFunctionDefinition(element)) return undefined;
    elements.push(element);
  }
  return elements;
}

function staticTupleIndex(expr: ts.Expression): number | undefined {
  if (!ts.isNumericLiteral(expr)) return undefined;
  const value = Number(expr.text);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

function tupleAllocationStatement(
  node: ts.ArrayLiteralExpression,
  checker: ts.TypeChecker,
):
  | {
      readonly statement: ts.VariableStatement;
      readonly declaration: ts.VariableDeclaration;
      readonly symbol: ts.Symbol;
      readonly elements: readonly ts.Expression[];
    }
  | undefined {
  let current: ts.Expression = node;
  while (
    current.parent &&
    (ts.isAsExpression(current.parent) ||
      ts.isSatisfiesExpression(current.parent) ||
      ts.isParenthesizedExpression(current.parent) ||
      ts.isNonNullExpression(current.parent))
  ) {
    current = current.parent;
  }
  const declaration = current.parent;
  if (
    !declaration ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer !== current ||
    !ts.isIdentifier(declaration.name)
  ) {
    return undefined;
  }
  const list = declaration.parent;
  if (!isLexicalList(list) || list.declarations.length !== 1) return undefined;
  const statement = list.parent;
  if (!ts.isVariableStatement(statement)) return undefined;
  const elements = tupleElements(current);
  if (!elements || elements.length === 0) return undefined;
  if (isExportedBinding(declaration, checker)) return undefined;
  const symbol = checker.getSymbolAtLocation(declaration.name);
  return symbol ? { statement, declaration, symbol, elements } : undefined;
}

function classifyTupleUses(
  symbol: ts.Symbol,
  container: ts.Node,
  declName: ts.Identifier,
  allocationStart: number,
  length: number,
  checker: ts.TypeChecker,
): TupleUseClassification {
  const accessed: number[] = [];
  const seen = new Set<number>();
  let readsLength = false;
  for (const ref of findReferences(symbol, container, checker)) {
    if (ref === declName) continue;
    if (ref.getStart() < allocationStart) {
      return {
        replaceable: false,
        accessedIndices: accessed,
        readsLength,
        badReason: "tuple used before allocation statement",
      };
    }
    const parent = ref.parent;
    if (ts.isElementAccessExpression(parent) && parent.expression === ref) {
      const index = staticTupleIndex(parent.argumentExpression);
      if (index === undefined) {
        return {
          replaceable: false,
          accessedIndices: accessed,
          readsLength,
          badReason: "dynamic tuple index",
        };
      }
      if (index >= length) {
        return {
          replaceable: false,
          accessedIndices: accessed,
          readsLength,
          badReason: "tuple index is outside the literal length",
        };
      }
      const reference = outerReferenceExpression(parent);
      const grand = reference.parent;
      if (ts.isDeleteExpression(grand)) {
        return {
          replaceable: false,
          accessedIndices: accessed,
          readsLength,
          badReason: "tuple element deleted",
        };
      }
      if (
        (ts.isCallExpression(grand) || ts.isNewExpression(grand)) &&
        grand.expression === reference
      ) {
        return {
          replaceable: false,
          accessedIndices: accessed,
          readsLength,
          badReason: "tuple element called as a method (this-binding)",
        };
      }
      if (ts.isTaggedTemplateExpression(grand) && grand.tag === reference) {
        return {
          replaceable: false,
          accessedIndices: accessed,
          readsLength,
          badReason: "tuple element used as a template tag",
        };
      }
      if (namesAssignedFunction(reference)) {
        return {
          replaceable: false,
          accessedIndices: accessed,
          readsLength,
          badReason: FUNCTION_NAME_REASON,
        };
      }
      if (!seen.has(index)) {
        seen.add(index);
        accessed.push(index);
      }
      continue;
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === ref) {
      if (parent.name.text !== "length") {
        return {
          replaceable: false,
          accessedIndices: accessed,
          readsLength,
          badReason: "tuple property access is not length",
        };
      }
      const reference = outerReferenceExpression(parent);
      const grand = reference.parent;
      if (
        ts.isDeleteExpression(grand) ||
        isAssignmentTarget(reference) ||
        ((ts.isCallExpression(grand) || ts.isNewExpression(grand)) &&
          grand.expression === reference) ||
        (ts.isTaggedTemplateExpression(grand) && grand.tag === reference)
      ) {
        return {
          replaceable: false,
          accessedIndices: accessed,
          readsLength,
          badReason: "tuple length is mutated or called",
        };
      }
      readsLength = true;
      continue;
    }
    return {
      replaceable: false,
      accessedIndices: accessed,
      readsLength,
      badReason: escapeReason(ref),
    };
  }
  return { replaceable: true, accessedIndices: accessed, readsLength };
}

interface Analysis {
  readonly replacements: Replacement[];
  readonly residue: LintResidue[];
  readonly tupleReplacements: TupleReplacement[];
  readonly tupleResidue: TupleResidue[];
}

/**
 * A function declaration is hoisted, so it can run while the initializers are
 * evaluated. If it names the object it would have found the binding not yet
 * initialized, and thrown. The scalars of earlier fields are already set.
 */
function readableTooEarly(
  symbol: ts.Symbol,
  scope: ts.Node,
  initializers: readonly ts.Expression[],
  checker: ts.TypeChecker,
): boolean {
  if (initializers.every((initializer) => isProvablyPure(initializer, checker))) return false;
  return findReferences(symbol, scope, checker).some((ref) => {
    for (let node: ts.Node = ref.parent; node && node !== scope; node = node.parent) {
      if (ts.isFunctionDeclaration(node)) return true;
    }
    return false;
  });
}

const EARLY_READ_REASON =
  "a function declaration can read the object while its fields are computed";

function analyze(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  noTransformNodes: ReadonlySet<ts.Node>,
  unchanged: (node: ts.Node) => boolean,
  assumptions: Assumptions,
): Analysis {
  const candidateIndex = buildCandidateIndex(sourceFile, checker);
  const replacements: Replacement[] = [];
  const residue: LintResidue[] = [];
  const tupleReplacements: TupleReplacement[] = [];
  const tupleResidue: TupleResidue[] = [];
  let counter = 0;

  for (const allocation of rankByProfitability(
    candidateIndex.objectAllocations,
    objectAllocationProfitability,
  )) {
    const scratchAllocation = scratchAllocationFor(allocation);
    const decl = scratchAllocation?.declaration;
    const symbol = allocation.symbol;
    if (!scratchAllocation || !decl || !symbol || !ts.isIdentifier(decl.name)) continue;
    if (isExportedBinding(decl, checker)) continue;
    if (isInsideNoTransform(scratchAllocation.statement, noTransformNodes)) continue;
    const initializer = scratchAllocation.initializer;
    if (!initializer) continue;

    const literal = asPlainObjectLiteral(initializer);
    if (!literal) continue;

    const profitability = objectAllocationProfitability(allocation);
    const scope = enclosingScope(decl);
    const uses = classifyUses(
      symbol,
      scope,
      decl.name,
      scratchAllocation.allocationName,
      scratchAllocation.statement.getStart(),
      checker,
    );
    // A field the literal does not define is looked up on Object.prototype
    // when read, and can reach a setter there when assigned. Nothing in this
    // file shows what another module put there.
    const inherited = uses.accessedKeys.find(
      (key) =>
        !literal.inits.has(key) &&
        (!assumptions.builtinPrototypes || OBJECT_PROTOTYPE_KEYS.has(key)),
    );
    // A scalar is a plain variable. It cannot stand for a field that the
    // object would answer from a prototype, and it names an anonymous function
    // after itself where the property definition named it after the key.
    const unfit = !unchanged(scope)
      ? "an earlier pass rewrote the scope that uses the object"
      : literal.inits.has("__proto__")
        ? "the literal sets its prototype"
        : inherited !== undefined
          ? OBJECT_PROTOTYPE_KEYS.has(inherited)
            ? `field ${inherited} is inherited from Object.prototype`
            : `field ${inherited} is not in the literal, so Object.prototype can supply it`
          : [...literal.inits.values()].some(isAnonymousFunctionDefinition)
            ? FUNCTION_NAME_REASON
            : readableTooEarly(symbol, scope, [...literal.inits.values()], checker)
              ? EARLY_READ_REASON
              : undefined;
    if (uses.replaceable && unfit !== undefined) {
      residue.push({
        statement: scratchAllocation.statement,
        blockingPredicate: unfit,
        inLoop: allocation.loopDepth > 0,
        asserted: false,
        profitability,
      });
    } else if (uses.replaceable) {
      // Union: literal keys (in order), then keys only seen in uses.
      const keys: string[] = [...literal.keys];
      for (const key of uses.accessedKeys) {
        if (!literal.inits.has(key)) keys.push(key);
      }
      if (keys.length > 0) {
        const incremental =
          literal.keys.length === 0 || uses.accessedKeys.some((k) => !literal.inits.has(k));
        const keyToScalar = new Map<string, string>();
        const id = counter++;
        const usedNames = collectIdentifierNames(scope);
        for (const key of keys) {
          keyToScalar.set(key, reserveName(`__hylo_s${id}_${scalarSuffix(key)}`, usedNames));
        }
        replacements.push({
          statement: scratchAllocation.statement,
          symbol,
          keys,
          literalInits: literal.inits,
          keyToScalar,
          keyToPropertyName: literal.propNames,
          tier: incremental ? 2 : 1,
          profitability,
        });
      } else {
        // A candidate with no fields to replace: considered, not applied.
        residue.push({
          statement: scratchAllocation.statement,
          blockingPredicate: "object has no accessed fields to scalar-replace",
          inLoop: allocation.loopDepth > 0,
          asserted: false,
          profitability,
        });
      }
    } else {
      // Every non-replaceable candidate is recorded (completeness), not only
      // loop-allocated ones, with the exact blocking predicate.
      const assertions = getAssertions(scratchAllocation.statement, sourceFile);
      const asserted = assertions.has("local") || assertions.has("reuse");
      residue.push({
        statement: scratchAllocation.statement,
        blockingPredicate: uses.badReason ?? "not provably local",
        inLoop: allocation.loopDepth > 0,
        asserted,
        profitability,
      });
    }
  }

  const visitTuples = (node: ts.Node, loopDepth: number): void => {
    if (isInsideNoTransform(node, noTransformNodes)) return;
    if (ts.isArrayLiteralExpression(node)) {
      const allocation = tupleAllocationStatement(node, checker);
      if (allocation) {
        const profitability: ProfitabilityScore = {
          score: 6 + loopDepth * 6,
          reasons: [
            `loopDepth=${loopDepth}`,
            "tuple allocation removal reduces temporary pressure",
          ],
        };
        const scope = enclosingScope(allocation.declaration);
        if (!unchanged(scope)) return;
        const uses = classifyTupleUses(
          allocation.symbol,
          scope,
          allocation.declaration.name as ts.Identifier,
          allocation.statement.getStart(),
          allocation.elements.length,
          checker,
        );
        const early =
          uses.replaceable &&
          readableTooEarly(allocation.symbol, scope, allocation.elements, checker);
        if (uses.replaceable && !early && uses.accessedIndices.length > 0) {
          const usedNames = collectIdentifierNames(scope);
          const id = counter++;
          const indexToScalar = new Map<number, string>();
          for (let index = 0; index < allocation.elements.length; index++) {
            indexToScalar.set(index, reserveName(`__hylo_t${id}_${index}`, usedNames));
          }
          tupleReplacements.push({
            statement: allocation.statement,
            symbol: allocation.symbol,
            length: allocation.elements.length,
            elements: allocation.elements,
            indexToScalar,
            profitability,
          });
        } else {
          tupleResidue.push({
            statement: allocation.statement,
            blockingPredicate: early
              ? EARLY_READ_REASON
              : uses.replaceable
                ? "tuple has no accessed slots to scalar-replace"
                : (uses.badReason ?? "tuple is not provably local"),
            inLoop: loopDepth > 0,
            profitability,
          });
        }
      }
    }
    if (
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
    ) {
      node.forEachChild((child) => visitTuples(child, loopDepth + 1));
      return;
    }
    node.forEachChild((child) => visitTuples(child, loopDepth));
  };
  visitTuples(sourceFile, 0);

  return { replacements, residue, tupleReplacements, tupleResidue };
}

/**
 * Build the pass. With no assumption it replaces only an object whose literal
 * defines every field that is used.
 */
export function createScratchElisionPass(assumptions: Assumptions = {}): Pass {
  return {
    name: "scratch-elision",
    transformer: (artifact: Artifact) => (context) => (sourceFile) => {
      const checker = artifact.oracle.checker;
      const { replacements, residue, tupleReplacements, tupleResidue } = analyze(
        sourceFile,
        checker,
        artifact.noTransformNodes,
        unchangedSince(artifact.sourceFile, sourceFile),
        assumptions,
      );

      // Every considered-but-not-applied candidate is recorded with its proof trace
      // and exact blocking predicate (the "maximum effort before skip" contract).
      for (const item of residue) {
        const reason = item.asserted
          ? `${item.blockingPredicate}; developer asserted reuse (hoist-to-scratch transform deferred)`
          : item.inLoop
            ? `${item.blockingPredicate}; assert @hylo reuse to enable hoisting`
            : item.blockingPredicate;
        recordDecision(artifact, {
          site: siteOf(item.statement),
          optimization: "scratch-elision",
          status: "skipped",
          reason,
          evidence: { tier: item.asserted ? 3 : 4, profitability: item.profitability },
          proof: new ProofBuilder()
            .pass("enumerate", "ranked object allocation candidate")
            .pass(
              "profitability",
              `score ${item.profitability.score}: ${item.profitability.reasons.join(", ")}`,
            )
            .fail("scalar-replaceable", item.blockingPredicate)
            .blocked(item.blockingPredicate),
        });
      }

      for (const item of tupleResidue) {
        recordDecision(artifact, {
          site: siteOf(item.statement),
          optimization: "tuple-sroa",
          status: "skipped",
          reason: item.inLoop
            ? `${item.blockingPredicate}; tuple allocation is inside a loop`
            : item.blockingPredicate,
          evidence: { tier: 4, profitability: item.profitability },
          proof: new ProofBuilder()
            .pass("enumerate", "ranked tuple allocation candidate")
            .pass(
              "profitability",
              `score ${item.profitability.score}: ${item.profitability.reasons.join(", ")}`,
            )
            .fail("scalar-replaceable", item.blockingPredicate)
            .blocked(item.blockingPredicate),
        });
      }

      if (replacements.length === 0 && tupleReplacements.length === 0) return sourceFile;

      const byStatement = new Map<ts.Statement, Replacement>();
      const bySymbol = new Map<ts.Symbol, Replacement>();
      const tupleByStatement = new Map<ts.Statement, TupleReplacement>();
      const tupleBySymbol = new Map<ts.Symbol, TupleReplacement>();
      for (const item of replacements) {
        byStatement.set(item.statement, item);
        bySymbol.set(item.symbol, item);
        recordDecision(artifact, {
          site: siteOf(item.statement),
          optimization: "scratch-elision",
          status: "applied",
          reason: "scalar-replaced a provably-local, non-escaping, non-observed object",
          evidence: { keys: item.keys, tier: item.tier, profitability: item.profitability },
          proof: new ProofBuilder()
            .pass("enumerate", "ranked object allocation candidate")
            .pass(
              "profitability",
              `score ${item.profitability.score}: ${item.profitability.reasons.join(", ")}`,
            )
            .pass("scalar-replaceable", "every use is a static-property access")
            .pass("reflective-observation", "never deleted, enumerated, spread, or in-tested")
            .applied(),
        });
      }
      for (const item of tupleReplacements) {
        tupleByStatement.set(item.statement, item);
        tupleBySymbol.set(item.symbol, item);
        recordDecision(artifact, {
          site: siteOf(item.statement),
          optimization: "tuple-sroa",
          status: "applied",
          reason: "scalar-replaced a provably-local, non-escaping tuple literal",
          evidence: {
            length: item.length,
            keys: [...item.indexToScalar.keys()],
            profitability: item.profitability,
          },
          proof: new ProofBuilder()
            .pass("enumerate", "ranked tuple allocation candidate")
            .pass(
              "profitability",
              `score ${item.profitability.score}: ${item.profitability.reasons.join(", ")}`,
            )
            .pass("scalar-replaceable", "every use is a static element access or length read")
            .pass(
              "reflective-observation",
              "never escaped, spread, enumerated, or dynamically indexed",
            )
            .applied(),
        });
      }

      const { factory } = context;
      const visit: ts.Visitor = (node) => {
        if (isNoTransformRoot(node, artifact.noTransformNodes)) return node;
        if (ts.isStatement(node)) {
          const item = byStatement.get(node);
          if (item) {
            const declarations = item.keys.map((key) => {
              const init = item.literalInits.get(key);
              const ident = factory.createIdentifier(item.keyToScalar.get(key)!);
              const propName = item.keyToPropertyName.get(key);
              if (propName) ts.setSourceMapRange(ident, propName);
              return factory.createVariableDeclaration(
                ident,
                undefined,
                undefined,
                init ? ts.visitNode(init, visit, ts.isExpression) : undefined,
              );
            });
            return factory.createVariableStatement(
              undefined,
              factory.createVariableDeclarationList(declarations, ts.NodeFlags.Let),
            );
          }
          const tuple = tupleByStatement.get(node);
          if (tuple) {
            const declarations = tuple.elements.map((init, index) =>
              factory.createVariableDeclaration(
                factory.createIdentifier(tuple.indexToScalar.get(index)!),
                undefined,
                undefined,
                ts.visitNode(init, visit, ts.isExpression),
              ),
            );
            return factory.createVariableStatement(
              undefined,
              factory.createVariableDeclarationList(declarations, ts.NodeFlags.Let),
            );
          }
        }
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
          const symbol = checker.getSymbolAtLocation(node.expression);
          const item = symbol ? bySymbol.get(symbol) : undefined;
          if (item) {
            const scalar = item.keyToScalar.get(node.name.text);
            if (scalar) {
              const ident = factory.createIdentifier(scalar);
              ts.setSourceMapRange(ident, node);
              return ident;
            }
          }
        }
        if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
          const symbol = checker.getSymbolAtLocation(node.expression);
          const item = symbol ? bySymbol.get(symbol) : undefined;
          const scalar = item
            ? item.keyToScalar.get(staticElementKey(node.argumentExpression) ?? "")
            : undefined;
          if (scalar) {
            const ident = factory.createIdentifier(scalar);
            ts.setSourceMapRange(ident, node);
            return ident;
          }
          const tuple = symbol ? tupleBySymbol.get(symbol) : undefined;
          const index = staticTupleIndex(node.argumentExpression);
          const tupleScalar = index === undefined ? undefined : tuple?.indexToScalar.get(index);
          if (tupleScalar) {
            const ident = factory.createIdentifier(tupleScalar);
            ts.setSourceMapRange(ident, node);
            return ident;
          }
        }
        if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
          const symbol = checker.getSymbolAtLocation(node.expression);
          const tuple = symbol ? tupleBySymbol.get(symbol) : undefined;
          if (tuple && node.name.text === "length") {
            return factory.createNumericLiteral(tuple.length);
          }
        }
        return ts.visitEachChild(node, visit, context);
      };

      return ts.visitEachChild(sourceFile, visit, context);
    },
  };
}

export const scratchElisionPass: Pass = createScratchElisionPass();
