// Resolves `window.x` and `self.x` to `globalThis.x` at build time. In a page
// they are the same object. In a native build `window` holds only the browser
// APIs, so that Bun can see which runtime APIs a program uses and drop the rest.
import type { Edit } from "./source-maps.ts";
import ts from "typescript";

export interface DynamicAccess {
  readonly line: number;
  readonly text: string;
}
export interface WindowAccess {
  readonly code: string;
  /** Names read or written through the window. */
  readonly names: readonly string[];
  /** `window[name]` with a name that is only known at run time. */
  readonly dynamic: readonly DynamicAccess[];
  /** What changed in the code, in its order. */
  readonly edits: readonly Edit[];
}

/** The window, or what a worker has in its place. See packages/host/workers/scope.ts. */
const SCOPE = "(globalThis.window ?? globalThis.hyloSelf)";

const ALIASES = new Set(["window", "self"]);
const SELF_REFERENCES = new Set(["window", "self", "globalThis"]);

// Functions that the native host always installs. A method call would pass the
// global object as `this` to code that Bun does not know, and Bun would then
// keep every API. These functions do not use `this`, so call them by name.
const HOST_FUNCTIONS = new Set([
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "createImageBitmap",
  "fetch",
  "reportError",
]);

/** Binds one file on its own, which is enough to tell a global from a local. */
function bind(code: string, fileName: string) {
  const options: ts.CompilerOptions = {
    allowJs: true,
    noLib: true,
    noResolve: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
  };
  const source = ts.createSourceFile(fileName, code, ts.ScriptTarget.ESNext, true);
  const host: ts.CompilerHost = {
    fileExists: (name) => name === fileName,
    readFile: () => undefined,
    getSourceFile: (name) => (name === fileName ? source : undefined),
    getDefaultLibFileName: () => "lib.d.ts",
    getCurrentDirectory: () => "",
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    writeFile: () => {},
  };
  return { source, checker: ts.createProgram([fileName], options, host).getTypeChecker() };
}

function unwrap(node: ts.Node): ts.Node {
  let outer = node;
  while (
    (ts.isParenthesizedExpression(outer.parent) ||
      ts.isNonNullExpression(outer.parent) ||
      ts.isAsExpression(outer.parent)) &&
    outer.parent.expression === outer
  )
    outer = outer.parent;
  return outer;
}

/** A destructuring pattern whose keys are all known, such as `{ a, b: c }`. */
function patternNames(pattern: ts.Node): string[] | undefined {
  if (!ts.isObjectBindingPattern(pattern)) return undefined;
  const names: string[] = [];
  for (const { dotDotDotToken, propertyName, name } of pattern.elements) {
    const key = propertyName ?? name;
    if (dotDotDotToken || !(ts.isIdentifier(key) || ts.isStringLiteral(key))) return undefined;
    names.push(key.text);
  }
  return names;
}

export function resolveWindowAccess(code: string, fileName = "module.js"): WindowAccess {
  if (!/\b(?:window|self)\b/.test(code)) return { code, names: [], dynamic: [], edits: [] };
  const { source, checker } = bind(code, fileName);
  // In a script, TypeScript also takes `window.x = 1` as a declaration of `x`.
  const isLocal = (name: string, at: ts.Node): boolean =>
    !!checker
      .resolveName(name, at, ts.SymbolFlags.Value, false)
      ?.declarations?.some(
        (node) =>
          ts.isVariableDeclaration(node) ||
          ts.isBindingElement(node) ||
          ts.isParameter(node) ||
          ts.isFunctionLike(node) ||
          ts.isClassLike(node) ||
          ts.isImportClause(node) ||
          ts.isImportSpecifier(node) ||
          ts.isNamespaceImport(node),
      );
  const names = new Set<string>();
  const dynamic: DynamicAccess[] = [];
  const edits: Edit[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && ALIASES.has(node.text) && isGlobalRead(node)) resolve(node);
    ts.forEachChild(node, visit);
  };
  const isGlobalRead = (node: ts.Identifier): boolean => {
    const { parent } = node;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
    if ("name" in parent && parent.name === node && !ts.isShorthandPropertyAssignment(parent))
      return false;
    if ("propertyName" in parent && parent.propertyName === node) return false;
    if ("label" in parent && parent.label === node) return false;
    return !isLocal(node.text, node);
  };
  const resolve = (node: ts.Identifier): void => {
    const value = unwrap(node);
    const { parent } = value;
    let accessed: string[] | undefined;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === value) {
      accessed = [parent.name.text];
    } else if (ts.isElementAccessExpression(parent) && parent.expression === value) {
      const key = parent.argumentExpression;
      if (ts.isStringLiteralLike(key)) accessed = [key.text];
      else {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        dynamic.push({ line: line + 1, text: parent.getText(source).slice(0, 120) });
      }
    } else if (
      ts.isBinaryExpression(parent) &&
      parent.right === value &&
      parent.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      ts.isStringLiteralLike(parent.left)
    ) {
      accessed = [parent.left.text];
    } else if (ts.isVariableDeclaration(parent) && parent.initializer === value) {
      accessed = patternNames(parent.name);
    }
    if (!accessed) {
      // Runtimes define `self` as the global object itself. The window that the
      // native host installs has the same browser APIs and nothing else.
      if (node.text === "self") replace(node, SCOPE);
      return;
    }
    // `window.self` must stay the window, never the global object as a value.
    if (accessed.some((name) => SELF_REFERENCES.has(name))) {
      if (node.text === "self") replace(node, SCOPE);
      return;
    }
    for (const name of accessed) names.add(name);
    if (
      value === node &&
      ts.isPropertyAccessExpression(parent) &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent &&
      HOST_FUNCTIONS.has(parent.name.text) &&
      !isLocal(parent.name.text, node)
    ) {
      edits.push({ start: node.getStart(source), end: parent.end, text: parent.name.text });
      return;
    }
    replace(node, "globalThis");
  };
  const replace = (node: ts.Identifier, text: string): void => {
    const shorthand = ts.isShorthandPropertyAssignment(node.parent);
    edits.push({
      start: node.getStart(source),
      end: node.end,
      text: shorthand ? `${node.text}: ${text}` : text,
    });
  };
  visit(source);

  let result = "";
  let from = 0;
  for (const { start, end, text } of edits) {
    result += code.slice(from, start) + text;
    from = end;
  }
  return { code: result + code.slice(from), names: [...names].sort(), dynamic, edits };
}
