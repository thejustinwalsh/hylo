// The one list of the workers that a built page can start. How each target runs
// them is not decided here: Bun compiles each as an entry point, and Hermes as a
// static unit or as bytecode.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { Script } from "./worker-text.ts";

export interface WorkerEntry {
  /** The script, from the page's folder. */
  readonly file: string;
  readonly type: "classic" | "module";
  /**
   * How a page asks for it: by the address of its file, or by a text that the
   * build worked out. Then `site` is the place in the page's scripts that makes
   * the Blob, and `fill` is the file whose text the page puts into it, if it does.
   */
  readonly text?: { readonly site: number; readonly fill?: string };
}
export interface Workers {
  readonly entries: readonly WorkerEntry[];
  /**
   * Scripts that start a worker which only exists at run time. The app needs an
   * interpreter for them.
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
    /^(?:window|self|globalThis|globalThis\.window)$/.test(node.expression.getText()));

/** A module only if the page says so, as in a browser. */
function typeOf(options: ts.Expression | undefined): WorkerEntry["type"] {
  if (!options || !ts.isObjectLiteralExpression(options)) return "classic";
  const isModule = options.properties.some(
    (property) =>
      ts.isPropertyAssignment(property) &&
      property.name.getText().replace(/["']/g, "") === "type" &&
      strings(property.initializer).includes("module"),
  );
  return isModule ? "module" : "classic";
}

const isImportScripts = (node: ts.CallExpression) =>
  /^(?:self\.|globalThis\.)?importScripts$/.test(node.expression.getText());

/** The first `importScripts("a.js")` that is on its own at the top of a script, with its files. */
function firstInclude(code: string, find: (name: string) => string | undefined) {
  const source = ts.createSourceFile("a.js", code, ts.ScriptTarget.ESNext, true);
  for (const statement of source.statements) {
    const call = ts.isExpressionStatement(statement) && statement.expression;
    if (!call || !ts.isCallExpression(call) || !isImportScripts(call)) continue;
    const files: string[] = [];
    for (const name of call.arguments) {
      const file = ts.isStringLiteralLike(name) ? find(name.text) : undefined;
      if (file) files.push(file);
    }
    if (files.length === call.arguments.length)
      return { start: statement.getStart(source), end: statement.end, files };
  }
  return undefined;
}

/**
 * Finds the workers of a built page. It writes the scripts of those that start
 * from a known text into `hylo-workers/`, and marks their place in the page.
 */
export function prepareWorkers(dist: string): Workers {
  const root = resolve(dist);
  const entries = new Map<string, WorkerEntry>();
  const dynamic = new Set<string>();
  let sites = 0;
  const nameOf = (path: string) => relative(root, path).replaceAll("\\", "/");
  const scripts = () =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.m?js$/.test(path))
      .map((path) => join(root, path))
      .sort();
  const isScript = (path: string) =>
    /\.m?js$/.test(path) && path.startsWith(root) && existsSync(path) && statSync(path).isFile();

  function scan(path: string): void {
    let code = readFileSync(path, "utf8");
    if (!/\bWorker\b|\bimportScripts\b/.test(code)) return;
    const find = (text: string) => {
      const from = text.replace(/[?#].*$/, "").replace(/^\//, "./");
      return [resolve(root, from), resolve(dirname(path), from)].find(isScript);
    };
    // The files that a classic worker imports become a part of it.
    const included = new Set([path]);
    for (;;) {
      const next = firstInclude(code, find);
      if (!next || next.files.some((file) => included.has(file))) break;
      const texts = next.files.map((file) => readFileSync(file, "utf8"));
      for (const file of next.files) included.add(file);
      code = `${code.slice(0, next.start)}${texts.join("\n;\n")}\n;${code.slice(next.end)}`;
    }
    const script = new Script(code);
    const marks = new Map<number, { end: number; site: number; gap: string }>();
    /** False if a part of the text only exists at run time, and no file of the app has it. */
    function addTexts(address: ts.Expression, type: WorkerEntry["type"]): boolean {
      const texts = script.texts(address);
      if (!texts) return false;
      const filled = texts.map((text) => {
        const names = text.names.map((name) => basename(name));
        const files = scripts().filter((file) => names.includes(basename(file)));
        return { text, fills: text.gaps.length ? files : [undefined] };
      });
      if (filled.some(({ text, fills }) => !fills.length || text.gaps.length > 1)) return false;
      for (const { text, fills } of filled) {
        if (marks.has(text.start)) continue;
        const site = sites++;
        marks.set(text.start, { end: text.end, site, gap: text.gaps[0] ?? '""' });
        mkdirSync(join(root, "hylo-workers"), { recursive: true });
        for (const [index, fill] of fills.entries()) {
          const file = `hylo-workers/${site}-${index}.js`;
          const content = fill ? readFileSync(fill, "utf8") : "";
          const whole = text.parts.map((part) => (typeof part === "number" ? content : part));
          writeFileSync(join(root, file), whole.join(""));
          entries.set(file, { file, type, text: { site, ...(fill && { fill: nameOf(fill) }) } });
        }
      }
      return true;
    }
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && isImportScripts(node)) dynamic.add(nameOf(path));
      if (ts.isNewExpression(node) && isWorker(node.expression) && node.arguments?.[0]) {
        const [address, options] = node.arguments;
        const type = typeOf(options);
        const file = strings(address!)
          .map(find)
          .find((found) => found !== undefined);
        if (file) entries.set(nameOf(file), { file: nameOf(file), type });
        else if (!addTexts(address!, type)) dynamic.add(nameOf(path));
      }
      ts.forEachChild(node, visit);
    };
    visit(script.source);
    for (const [start, { end, site, gap }] of [...marks].sort(([a], [b]) => b - a))
      code = `${code.slice(0, start)}globalThis.hyloWorkerText(${code.slice(start, end)},${site},${gap})${code.slice(end)}`;
    if (marks.size || included.size > 1) writeFileSync(path, code);
  }
  // The text of a worker can start others, so go on until there is no new script.
  const done = new Set<string>();
  for (let next = scripts(); next.length; next = scripts().filter((path) => !done.has(path)))
    for (const path of next) {
      done.add(path);
      scan(path);
    }
  return { entries: [...entries.values()], dynamic: [...dynamic].sort() };
}
