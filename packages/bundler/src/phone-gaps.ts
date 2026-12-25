// Finds what a script can do in the desktop app and not yet on a phone, where the
// engine is Hermes. gaps.ts finds what no native app can do.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import type { Gap } from "./gaps.ts";

const inProgram = "Format the text in the program.";
const ownFormat = `On a phone it ignores them and uses the phone's own format. ${inProgram}`;
/** Hermes has these methods, but they take no locale and few options. */
const localeMethods = new Map<string, readonly [count: number, advice: string]>([
  [
    "toLocaleString",
    [
      0,
      `On a phone it uses the phone's own language, and throws for a style, such as a currency. ${inProgram}`,
    ],
  ],
  ["toLocaleDateString", [0, ownFormat]],
  ["toLocaleTimeString", [0, ownFormat]],
  ["localeCompare", [1, "On a phone it ignores them, `numeric` too. Compare in the program."]],
  ["toLocaleUpperCase", [0, "On a phone it ignores the locale."]],
  ["toLocaleLowerCase", [0, "On a phone it ignores the locale."]],
]);
/** The options of a number's toLocaleString that work. See host/runtime/hermes/apis/numbers.ts. */
const numberOptions = new Set(["minimumFractionDigits", "maximumFractionDigits", "useGrouping"]);
const shared: Readonly<Record<string, string>> = {
  SharedArrayBuffer:
    "It does not exist on a phone. Send an ArrayBuffer in the transfer list of postMessage.",
  Atomics: "It does not exist on a phone. Send messages between the page and its workers.",
};
const GLOBALS = new Set(["window", "self", "globalThis"]);

const isUndefined = (node: ts.Expression): boolean =>
  (ts.isIdentifier(node) && node.text === "undefined") ||
  (ts.isArrayLiteralExpression(node) && !node.elements.length);

/** Whether these arguments change nothing, or are options that work. */
function worksWith(method: string, args: readonly ts.Expression[]): boolean {
  const [locale, options, ...rest] = args;
  if (args.every(isUndefined)) return true;
  if (method !== "toLocaleString" || rest.length || !locale || !isUndefined(locale)) return false;
  return (
    !!options &&
    ts.isObjectLiteralExpression(options) &&
    options.properties.every(
      ({ name }) => name && ts.isIdentifier(name) && numberOptions.has(name.text),
    )
  );
}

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
      // `Intl` exists on a phone, so testing for it does not help.
      if (node.text === "Intl" && !isTest(node) && !isTried(node))
        report(
          node,
          "Intl",
          "Intl",
          `Its classes throw on a phone, also after a test for Intl. ${inProgram}`,
        );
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
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name } = node.expression;
      const method = localeMethods.get(name.text);
      if (method && !worksWith(name.text, node.arguments.slice(method[0])))
        report(name, "", `${name.text}() with a locale or options`, method[1]);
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
