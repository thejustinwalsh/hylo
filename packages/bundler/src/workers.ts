// Finds the scripts that a built page starts as workers. Each becomes an entry
// point of the app, so that Bun compiles it ahead of time like the page.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

export interface Workers {
  /** Scripts that start as workers, as paths from the page's folder. */
  readonly files: readonly string[];
  /**
   * Scripts that start a worker from text or from an address that only exists at
   * run time, such as a Blob. The app needs Bun's interpreter for them.
   */
  readonly dynamic: readonly string[];
}

/** The strings in an expression, such as the names in `new URL("assets/a.js", location.href)`. */
function strings(node: ts.Node, found: string[] = []): string[] {
  if (ts.isStringLiteralLike(node)) found.push(node.text);
  ts.forEachChild(node, (child) => void strings(child, found));
  return found;
}

/** `Worker`, or `window.Worker` and the like. */
const isWorker = (node: ts.Expression) =>
  (ts.isIdentifier(node) && node.text === "Worker") ||
  (ts.isPropertyAccessExpression(node) &&
    node.name.text === "Worker" &&
    ts.isIdentifier(node.expression) &&
    /^(?:window|self|globalThis)$/.test(node.expression.text));

/** The workers that a script starts, or `undefined` for one that it names only at run time. */
export function startedWorkers(code: string, find: (name: string) => string | undefined) {
  const found: (string | undefined)[] = [];
  if (!/\bWorker\b|\bimportScripts\b/.test(code)) return found;
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && isWorker(node.expression) && node.arguments?.[0])
      found.push(
        strings(node.arguments[0])
          .map(find)
          .find((file) => file !== undefined),
      );
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "importScripts"
    )
      found.push(undefined);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("script.js", code, ts.ScriptTarget.ESNext));
  return found;
}

/** Follow the page's scripts, and then the scripts of each worker. */
export function findWorkers(dist: string): Workers {
  const root = resolve(dist);
  const files = new Set<string>();
  const dynamic = new Set<string>();
  const scripts = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.m?js$/.test(path))
    .map((path) => join(root, path));
  const name = (path: string) => relative(root, path).replaceAll("\\", "/");
  const isScript = (path: string) =>
    /\.m?js$/.test(path) && path.startsWith(root) && existsSync(path) && statSync(path).isFile();
  for (const script of scripts) {
    const started = startedWorkers(readFileSync(script, "utf8"), (text) => {
      const path = text.replace(/[?#].*$/, "").replace(/^\//, "./");
      return [resolve(root, path), resolve(dirname(script), path)].find(isScript);
    });
    for (const worker of started)
      if (worker) files.add(name(worker));
      else dynamic.add(name(script));
  }
  return { files: [...files].sort(), dynamic: [...dynamic].sort() };
}
