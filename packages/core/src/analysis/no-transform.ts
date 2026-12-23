import * as ts from "typescript";
import type { HyloConfig } from "../config.ts";
import { getAssertions } from "./assert.ts";

function rootForDeclaration(node: ts.Node): ts.Node {
  if (ts.isVariableDeclaration(node)) {
    const statement = node.parent.parent;
    if (ts.isVariableStatement(statement)) return statement;
  }
  return node;
}

function functionLikeBody(node: ts.Node): ts.Node | undefined {
  if (ts.isFunctionDeclaration(node)) return node.body;
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer &&
    (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
  ) {
    return node.initializer.body;
  }
  return undefined;
}

function hasNoTransformDirective(node: ts.Node, sourceFile: ts.SourceFile): boolean {
  const assertions = getAssertions(rootForDeclaration(node), sourceFile);
  if (assertions.has("no-transform") || assertions.has("dsl")) return true;

  const text = sourceFile.getFullText();
  const ranges = ts.getLeadingCommentRanges(text, rootForDeclaration(node).getFullStart()) ?? [];
  return ranges.some((range) => /@hylo-dsl\b/.test(text.slice(range.pos, range.end)));
}

/** Compute function-like subtrees that no optimization pass may transform. */
export function computeNoTransformNodes(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  config: HyloConfig,
): ReadonlySet<ts.Node> {
  const named = new Map<string, ts.Node>();
  const bySymbol = new Map<ts.Symbol, ts.Node>();
  const roots = new Set<ts.Node>();

  const collect = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      named.set(node.name.text, node);
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol) bySymbol.set(symbol, node);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      named.set(node.name.text, node);
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol) bySymbol.set(symbol, node);
    }
    node.forEachChild(collect);
  };
  collect(sourceFile);

  for (const name of config.noTransformEntryPoints) {
    const node = named.get(name);
    if (node) roots.add(node);
  }
  for (const node of named.values()) {
    if (hasNoTransformDirective(node, sourceFile)) roots.add(node);
  }

  const noTransform = new Set<ts.Node>();
  const queue = [...roots];
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    if (noTransform.has(rootForDeclaration(node))) continue;
    noTransform.add(rootForDeclaration(node));

    const body = functionLikeBody(node);
    if (!body) continue;
    const visitCalls = (current: ts.Node): void => {
      if (ts.isCallExpression(current) && ts.isIdentifier(current.expression)) {
        const symbol = checker.getSymbolAtLocation(current.expression);
        const decl = symbol ? bySymbol.get(symbol) : undefined;
        if (decl) queue.push(decl);
      }
      current.forEachChild(visitCalls);
    };
    visitCalls(body);
  }
  return noTransform;
}

export function isInsideNoTransform(node: ts.Node, roots: ReadonlySet<ts.Node>): boolean {
  let current: ts.Node | undefined = node;
  while (current) {
    if (roots.has(current)) return true;
    current = current.parent;
  }
  return false;
}

export function isNoTransformRoot(node: ts.Node, roots: ReadonlySet<ts.Node>): boolean {
  return roots.has(node);
}
