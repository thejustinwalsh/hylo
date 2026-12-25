// Runs the modules of a Vite dev server in an app, whose engine has no modules. Vite writes each
// one as a function that asks for its imports. The addresses are those of a browser, so Vite's
// own client can load a changed module under a new address.
import { webScript } from "../../../workers/web-script.ts";
import { native } from "../native.ts";
import { moduleText } from "./dev-channel.ts";

interface Module {
  readonly exports: Record<string, unknown>;
  /** Settles when the module has run. */
  readonly ready: Promise<void>;
  /** The modules that it waits for now. */
  readonly waits: Set<string>;
  done: boolean;
}
type Body = (...parts: unknown[]) => Promise<void>;
const modules = new Map<string, Module>();
const texts = new Map<string, Promise<string>>();
let base: URL;

/** Asks for the text before it is needed, so that the imports of a module come together. */
const text = (path: string) => {
  let found = texts.get(path);
  if (!found) texts.set(path, (found = moduleText(path)));
  return found;
};
/** `import` of `name` in the module at `from`, as a path of the server. */
function resolve(name: string, from: string): string {
  const { origin, href } = new URL(name, new URL(from, base));
  if (origin !== base.origin) throw new Error("A page cannot import " + href);
  return href.slice(origin.length);
}
/** Whether `path` waits for `target`, directly or through others. */
function waitsFor(path: string, target: string, seen = new Set<string>()): boolean {
  if (path === target) return true;
  if (seen.has(path)) return false;
  seen.add(path);
  return [...(modules.get(path)?.waits ?? [])].some((next) => waitsFor(next, target, seen));
}

const parameters =
  "__vite_ssr_exports__,__vite_ssr_import_meta__,__vite_ssr_import__,__vite_ssr_dynamic_import__," +
  "__vite_ssr_exportAll__,__vite_ssr_exportName__";

async function run(path: string, exports: object, waits: Set<string>): Promise<void> {
  const code = await text(path);
  texts.delete(path);
  for (const [, name] of code.matchAll(/^\/\/hylo-import (.*)$/gm)) void text(resolve(name!, path));
  const url = new URL(path, base).href;
  // On the first line, so that the lines of errors stay.
  const body = native.dev!.evaluate(
    `(async function (${parameters}) {"use strict";${webScript(code)}\n})`,
    url,
  ) as Body;
  const define = (name: string, get: () => unknown) =>
    Object.defineProperty(exports, name, { enumerable: true, configurable: true, get });
  await body(
    exports,
    { url, env: {} },
    (name: string) => load(resolve(name, path), path),
    (name: unknown) => load(resolve(String(name), path)),
    (from: Record<string, unknown>) => {
      for (const name in from)
        if (name !== "default" && !(name in exports)) define(name, () => from[name]);
    },
    define,
  );
}

/** The exports of a module after it has run. `importer` waits for it until then. */
export async function load(path: string, importer?: string): Promise<Record<string, unknown>> {
  let found = modules.get(path);
  if (!found) {
    const exports = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const waits = new Set<string>();
    const ready = run(path, exports, waits);
    modules.set(path, (found = { exports, ready, waits, done: false }));
    ready.then(
      () => (found!.done = true),
      // A later import tries again.
      () => modules.delete(path),
    );
  }
  if (found.done) return found.exports;
  // In a circle of imports, the first one gets what is there.
  if (importer !== undefined && waitsFor(path, importer)) return found.exports;
  const waits = importer === undefined ? undefined : modules.get(importer)?.waits;
  waits?.add(path);
  try {
    await found.ready;
  } finally {
    waits?.delete(path);
  }
  return found.exports;
}

export function serveModules(server: string): void {
  base = new URL(server);
}
