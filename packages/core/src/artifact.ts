import * as ts from "typescript";
import type { TypeOracle } from "./oracle.ts";
import type { DecisionRecord } from "./decision.ts";
import type { ModuleGraph } from "./analysis/module-graph.ts";

/**
 * The thing every pass and the analysis core attach to. In Unit 1 it is a thin
 * wrapper over the TypeScript AST plus the oracle and a decision collector. Real
 * normalization and desugaring grow this in later units; the wrapper is the
 * honest minimal start, not a placeholder.
 */
export interface Artifact {
  readonly program: ts.Program;
  readonly sourceFile: ts.SourceFile;
  readonly oracle: TypeOracle;
  /** Roots that embedded compiler DSLs mark as no-touch transform islands. */
  readonly noTransformNodes: ReadonlySet<ts.Node>;
  /** Closed-world module graph visible to this transform root. */
  readonly moduleGraph: ModuleGraph;
  /** Bounded optimization round. Single-pass transforms are round 1. */
  readonly optimizationRound: number;
  /** Mutable collector. Empty in Unit 1; passes push to it in Unit 2+. */
  readonly decisions: DecisionRecord[];
}

/**
 * Record one decision on the artifact. Every pass calls this whether it applied
 * or skipped: the record is the evidence the analysis ran and the seam the
 * project-3 linter reads. The `site` is filled from a node so the linter can
 * point at the exact source span.
 */
export function recordDecision(artifact: Artifact, record: DecisionRecord): void {
  const candidateId = `${record.optimization}:${record.site.fileName}:${record.site.pos}:${record.site.end}`;
  artifact.decisions.push({
    ...record,
    planner: {
      candidateId,
      round: artifact.optimizationRound,
      outcome: record.status,
      moduleId: artifact.moduleGraph.root,
      originChain: artifact.moduleGraph.modules,
      ...record.planner,
    },
  });
}

function nameOfProperty(name: ts.PropertyName | undefined): string | undefined {
  if (!name) return undefined;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name)) {
    return name.text;
  }
  if (ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

function inferFunctionLikeName(node: ts.FunctionLikeDeclaration): string | undefined {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  ) {
    return nameOfProperty(node.name);
  }
  if (ts.isConstructorDeclaration(node)) return "constructor";
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
      return parent.name.text;
    }
    if (ts.isPropertyAssignment(parent)) {
      return nameOfProperty(parent.name);
    }
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (ts.isIdentifier(parent.left)) return parent.left.text;
      if (ts.isPropertyAccessExpression(parent.left)) return parent.left.name.text;
    }
  }
  return undefined;
}

function scopePathOf(node: ts.Node): string[] {
  const names: string[] = [];
  let current: ts.Node | undefined = node;
  while (current && !ts.isSourceFile(current)) {
    if (ts.isClassLike(current) && current.name) {
      names.push(current.name.text);
    } else if (
      ts.isFunctionDeclaration(current) ||
      ts.isMethodDeclaration(current) ||
      ts.isGetAccessorDeclaration(current) ||
      ts.isSetAccessorDeclaration(current) ||
      ts.isConstructorDeclaration(current) ||
      ts.isArrowFunction(current) ||
      ts.isFunctionExpression(current)
    ) {
      const name = inferFunctionLikeName(current);
      names.push(name ?? "<anonymous>");
    }
    current = current.parent;
  }
  return names.reverse();
}

/** Build a decision `site` from a node, the form the linter needs to locate it. */
export function siteOf(node: ts.Node): DecisionRecord["site"] {
  const sourceFile = node.getSourceFile();
  const fileName = sourceFile?.fileName ?? "<unknown>";
  let start = -1;
  let end = -1;
  let line = 0;
  let column = 0;
  if (sourceFile && typeof sourceFile.text === "string") {
    try {
      start = node.getStart(sourceFile);
      end = node.getEnd();
      const lc = sourceFile.getLineAndCharacterOfPosition(start);
      line = lc.line + 1;
      column = lc.character + 1;
    } catch {
      // synthesized node or missing source text mapping
    }
  }
  return {
    fileName,
    pos: start,
    end,
    line,
    column,
    scopePath: scopePathOf(node),
  };
}
