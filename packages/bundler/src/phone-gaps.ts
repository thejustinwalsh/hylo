// Finds what a script can do in the desktop app and not yet on a phone, where the
// engine is Hermes. gaps.ts finds what no native app can do.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import type { Gap } from "./gaps.ts";

/** What Hermes' own Intl lacks. */
const intlGaps = new Set([
  "DisplayNames",
  "DurationFormat",
  "ListFormat",
  "Locale",
  "PluralRules",
  "RelativeTimeFormat",
  "Segmenter",
  "supportedValuesOf",
]);
const shared: Readonly<Record<string, string>> = {
  SharedArrayBuffer:
    "It does not exist on a phone. Send an ArrayBuffer in the transfer list of postMessage.",
  Atomics: "It does not exist on a phone. Send messages between the page and its workers.",
};
const GLOBALS = new Set(["window", "self", "globalThis"]);

/** Whether an error at this place is caught by the same function. */
function isTried(node: ts.Node): boolean {
  for (let at = node; at.parent && !ts.isFunctionLike(at); at = at.parent)
    if (ts.isTryStatement(at.parent) && at.parent.tryBlock === at && at.parent.catchClause)
      return true;
  return false;
}

/** Whether the name is a value here, and not a key or the name of a property. */
function isValue(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent))
    return (
      parent.expression === node ||
      (ts.isIdentifier(parent.expression) && GLOBALS.has(parent.expression.text))
    );
  return !(
    (ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isBindingElement(parent) ||
      ts.isJsxAttribute(parent)) &&
    parent.name === node
  );
}

/** Whether the script asks if the name exists here, instead of using it. */
function isTest(node: ts.Node): boolean {
  let at = node;
  // window.Atomics
  if (ts.isPropertyAccessExpression(at.parent) && at.parent.name === at) at = at.parent;
  const { parent } = at;
  if (ts.isPropertyAccessExpression(parent)) return !!parent.questionDotToken;
  if (ts.isIfStatement(parent)) return parent.expression === at;
  if (ts.isConditionalExpression(parent)) return parent.condition === at;
  return (
    ts.isTypeOfExpression(parent) ||
    ts.isPrefixUnaryExpression(parent) ||
    (ts.isBinaryExpression(parent) &&
      parent.left === at &&
      parent.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword)
  );
}

export function phoneScriptGaps(file: string, code: string): Gap[] {
  const kind = /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX;
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
  const found: { name: string; gap: Gap }[] = [];
  // Names that the script declares, or tests before it uses them.
  const known = new Set<string>();
  const report = (node: ts.Node, name: string, feature: string, advice: string) => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push({ name, gap: { file, line: line + 1, column: character + 1, feature, advice } });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node)) return;
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isImportSpecifier(node) ||
        ts.isImportClause(node) ||
        ts.isNamespaceImport(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    )
      known.add(node.name.text);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      ts.isStringLiteralLike(node.left) &&
      Object.hasOwn(shared, node.left.text)
    )
      known.add(node.left.text);
    if (ts.isIdentifier(node) && isValue(node)) {
      if (Object.hasOwn(shared, node.text)) {
        if (isTest(node)) known.add(node.text);
        else if (!isTried(node)) report(node, node.text, node.text, shared[node.text]!);
      }
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      intlGaps.has(node.name.text) &&
      /^(?:(?:window|self|globalThis)\.)?Intl$/.test(node.expression.getText(source))
    ) {
      const name = `Intl.${node.name.text}`;
      if (isTest(node)) known.add(name);
      else if (!isTried(node))
        report(node, name, name, "It does not exist on a phone. Format the text in the program.");
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === "reload") {
      const owner = node.expression;
      const ofWindow =
        ts.isPropertyAccessExpression(owner) &&
        owner.name.text === "location" &&
        ts.isIdentifier(owner.expression) &&
        /^(?:window|self|globalThis|document|top|parent)$/.test(owner.expression.text);
      if (ofWindow || (ts.isIdentifier(owner) && owner.text === "location"))
        report(
          node,
          ofWindow ? "" : "location",
          "location.reload",
          "It does nothing in a phone release yet. Reset the game in the program.",
        );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.filter(({ name }) => !known.has(name)).map(({ gap }) => gap);
}

/** The gaps in the game's own scripts. Packages are left out, as in gaps.ts. */
export function phoneGaps(root: string, files: Iterable<string>): Gap[] {
  const gaps: Gap[] = [];
  for (const path of files)
    if (
      /\.[cm]?[jt]sx?$/i.test(path) &&
      !/[\\/]node_modules[\\/]/.test(path) &&
      existsSync(path) &&
      statSync(path).isFile()
    )
      gaps.push(
        ...phoneScriptGaps(relative(root, path).replaceAll("\\", "/"), readFileSync(path, "utf8")),
      );
  return gaps;
}
