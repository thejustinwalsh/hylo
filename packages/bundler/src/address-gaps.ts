// Finds a WebSocket whose address comes from the page's own. In an app without the build's
// webAddress option that is a file: address, so the connection fails.
import { existsSync, readFileSync, statSync } from "node:fs";
import { relative } from "node:path";
import ts from "typescript";
import type { Gap } from "./gaps.ts";

const advice =
  "In the app location is a file: address, so it cannot connect. Name the game's address on the " +
  "web with --web-address (webAddress).";
const GLOBALS = new Set(["window", "self", "globalThis", "document"]);

/** Whether this is the page's `location`, and not a property or a name of the script. */
function isLocation(node: ts.Node): boolean {
  if (!ts.isIdentifier(node) || node.text !== "location") return false;
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node)
    return ts.isIdentifier(parent.expression) && GLOBALS.has(parent.expression.text);
  return !(ts.isPropertyAssignment(parent) && parent.name === node);
}

export function addressScriptGaps(file: string, code: string): Gap[] {
  if (!code.includes("WebSocket") || !code.includes("location")) return [];
  const kind = /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX;
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
  const values = new Map<string, ts.Node[]>();
  const sockets: ts.NewExpression[] = [];
  let hasOwnLocation = false;
  const collect = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isBindingElement(node) ||
        ts.isImportSpecifier(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      const { text } = node.name;
      if (text === "location") hasOwnLocation = true;
      const value = ts.isFunctionDeclaration(node)
        ? node.body
        : ts.isImportSpecifier(node)
          ? undefined
          : node.initializer;
      if (value) values.set(text, [...(values.get(text) ?? []), value]);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    )
      values.set(node.left.text, [...(values.get(node.left.text) ?? []), node.right]);
    if (
      ts.isNewExpression(node) &&
      /^(?:(?:window|self|globalThis)\.)?WebSocket$/.test(node.expression.getText(source))
    )
      sockets.push(node);
    ts.forEachChild(node, collect);
  };
  collect(source);
  if (hasOwnLocation) return [];
  /** Follows the names of this file. */
  const usesLocation = (node: ts.Node, seen: Set<string>): boolean => {
    if (isLocation(node)) return true;
    if (ts.isIdentifier(node) && !seen.has(node.text)) {
      seen.add(node.text);
      if (values.get(node.text)?.some((value) => usesLocation(value, seen))) return true;
    }
    return !!ts.forEachChild(node, (child) => usesLocation(child, seen) || undefined);
  };
  return sockets
    .filter(({ arguments: [address] = [] as never }) => address && usesLocation(address, new Set()))
    .map((node) => {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      const feature = "a WebSocket at the page's own address";
      return { file, line: line + 1, column: character + 1, feature, advice };
    });
}

/** The gaps in the game's own scripts. Packages are left out, as in gaps.ts. */
export function addressGaps(root: string, files: Iterable<string>): Gap[] {
  const gaps: Gap[] = [];
  for (const path of files)
    if (
      /\.[cm]?[jt]sx?$/i.test(path) &&
      !/[\\/]node_modules[\\/]/.test(path) &&
      existsSync(path) &&
      statSync(path).isFile()
    )
      gaps.push(
        ...addressScriptGaps(
          relative(root, path).replaceAll("\\", "/"),
          readFileSync(path, "utf8"),
        ),
      );
  return gaps;
}
