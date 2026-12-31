// The files that join a page's workers to an app, for each target. The command runs this,
// not Bun, because the npm package has TypeScript only inside the command. A worker's own
// module puts a browser's worker scope on the thread, and then runs the script. The
// table finds that module for an address, or for a text that the build compiled.
import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { textKey } from "./text-key.ts";
import { classicScript } from "./classic-script.ts";
import type { WorkerEntry } from "./workers.ts";

export interface StageOptions {
  readonly workers: readonly WorkerEntry[];
  /** The folder of the built page. */
  readonly page: string;
  /** Where the files go. */
  readonly stage: string;
  /** Bun starts a worker from the address of its module, and Hermes from the unit's name. */
  readonly target: "bun" | "hermes";
  /** The app can run a worker whose text only exists at run time. */
  readonly interpret: boolean;
  /** Bytecode scripts do not occupy Static Hermes unit slots. */
  readonly bytecode?: boolean;
  /** writeNetwork made its module. */
  readonly limited: boolean;
}

export interface NetworkOptions {
  /** The only hosts that the app may reach. */
  readonly hosts?: readonly string[] | undefined;
  /** The page's address on the web, and the files that the app has beside its page. */
  readonly web?: { readonly address: string; readonly files: readonly string[] } | undefined;
}

/**
 * Writes the module that tells the page, or a worker, which hosts it may reach and which address
 * it has on the web. It must come first. False if there is nothing to tell.
 */
export function writeNetwork(
  stage: string,
  { hosts, web }: NetworkOptions,
  target: "bun" | "hermes",
): boolean {
  // Bun resolves the generated module through symlinks before its imports.
  const directory = realpathSync(stage);
  const lines: string[] = [];
  const call = (file: string, name: string, ...values: unknown[]) => {
    const from = relative(
      directory,
      fileURLToPath(new URL("../../host/workers/" + file, import.meta.url)),
    );
    const path = from.replaceAll("\\", "/");
    lines.unshift(
      `import { ${name} } from ${JSON.stringify(isAbsolute(from) || from.startsWith(".") ? path : "./" + path)};`,
    );
    lines.push(`${name}(${values.map((value) => JSON.stringify(value)).join(", ")});`);
  };
  if (target === "bun") call("app-files.ts", "restrictAppFiles");
  if (hosts) {
    if (target === "bun") call("limit-network.ts", "limitNetwork", hosts);
    else call("allowed-hosts.ts", "allowHosts", hosts);
  }
  if (web) {
    call("web-address.ts", "useWebAddress", web.address, web.files);
    if (target === "bun") call("send-origin.ts", "sendOrigin");
  }
  if (lines.length) writeFileSync(join(stage, "network.ts"), lines.join("\n") + "\n");
  return lines.length > 0;
}

/** Writes them. The result has the names of the workers' modules, without `.ts`. */
export function stageWorkers({
  workers,
  page,
  stage,
  target,
  interpret,
  bytecode,
  limited,
}: StageOptions): string[] {
  const directory = realpathSync(stage);
  const scripts = realpathSync(page);
  const specifier = (path: string) => {
    // On Windows a file on another drive has no relative path.
    const from = relative(directory, path).replaceAll("\\", "/");
    return JSON.stringify(isAbsolute(from) || from.startsWith(".") ? from : "./" + from);
  };
  const host = (name: string) =>
    specifier(fileURLToPath(new URL("../../host/workers/" + name, import.meta.url)));
  const write = (name: string, code: string) => writeFileSync(join(stage, name + ".ts"), code);
  const modules: Record<string, string> = {};
  const texts: Record<string, string> = {};
  const names: string[] = [];
  const add = (name: string, script: string) => {
    names.push(name);
    write(name, `import "./worker-scope.ts";\nimport ${script};`);
  };
  for (const [index, { file, type, text }] of workers.entries()) {
    const path = join(scripts, file);
    const name = `worker-${index}`;
    if (text) {
      const fill = text.fill ? readFileSync(join(page, text.fill), "utf8") : "";
      texts[`${text.site}:${textKey(fill)}`] = name;
    } else modules[file] = name;
    if (type === "classic") writeFileSync(path + ".cjs", classicScript(readFileSync(path, "utf8")));
    add(name, specifier(type === "classic" ? path + ".cjs" : path));
  }
  if (interpret) add("worker-text", host("run-text.ts"));
  // Static Hermes has eight unit slots for the whole process. Leave room for the
  // reserved slot, externs, the page and typed startup. Dispatch by the resolved
  // script name (including compiled Blob scripts) in each worker's own runtime.
  const group = target === "hermes" && !bytecode && names.length > 4;
  if (group) {
    write(
      "worker-group",
      `import "./worker-scope.ts";
import { given } from ${host("hermes/platform.ts")};
switch ((given as { entry: string }).entry) {
${names.map((name) => `  case "${name}": await import("./${name}.ts"); break;`).join("\n")}
  default: throw new Error("Unknown worker entry");
}`,
    );
  }
  write(
    "worker-table",
    `import { textKey } from ${specifier(fileURLToPath(new URL("text-key.ts", import.meta.url)))};
const modules: Record<string, string> = ${JSON.stringify(modules)};
const texts: Record<string, string> = ${JSON.stringify(texts)};
/** The addresses of Blobs whose text the build compiled. */
const blobs = new Map<string, string>();
// The build put a call of this around the address of each such Blob.
(globalThis as any).hyloWorkerText = (href: string, site: number, gap: unknown) => {
  const name = texts[site + ":" + textKey(String(gap))];
  if (name) blobs.set(href, name);
  return href;
};
/** The module for a script at \`href\`, in an app whose page is at \`base\`. */
export function moduleOf(href: string, base: string): string | undefined {
  const folder = new URL(".", base).href;
  const path = href.startsWith(folder) ? decodeURI(href.slice(folder.length).replace(/[?#].*$/, "")) : "";
  const name = blobs.get(href) ?? (Object.hasOwn(modules, path) ? modules[path] : ${interpret ? '"worker-text"' : "undefined"});
  return name && ${target === "bun" ? "new URL(`./${name}.ts`, import.meta.url).href" : group ? '"worker-group#" + name' : "name"};
}`,
  );
  write(
    "worker-scope",
    `${limited ? 'import "./network.ts";\n' : ""}import { start } from ${host("scope.ts")};
import { installWorkers } from ${host("worker.ts")};
import { moduleOf } from "./worker-table.ts";
installWorkers({ href: start.href, base: start.base,${target === "bun" ? " compiled: true," : ""} module: (href) => moduleOf(href, start.base) });`,
  );
  return group ? ["worker-group"] : names;
}

/**
 * In an app a script's own address is inside the program. The game names its files and
 * workers from the address that the script has on the web, so this puts that one there.
 */
export function writeAddresses(page: string): void {
  for (const name of readdirSync(page, { recursive: true, encoding: "utf8" })) {
    if (!/\.(?:m?js|cjs)$/.test(name)) continue;
    const file = join(page, name);
    const code = readFileSync(file, "utf8");
    if (!code.includes("import.meta.url")) continue;
    const places: number[] = [];
    const visit = (node: ts.Node): void => {
      // The words can also be in a string, as in Vite's inline workers.
      if (ts.isPropertyAccessExpression(node) && node.getText() === "import.meta.url")
        places.push(node.getStart());
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(name, code, ts.ScriptTarget.ESNext, true));
    // A worker's address is its own script's, and its modules are beside it.
    const web = name.replaceAll("\\", "/").replace(/\.cjs$/, "");
    const own = `new URL(typeof document === "undefined" ? ${JSON.stringify(basename(web))} : ${JSON.stringify(web)}, globalThis.hyloFiles ?? globalThis.location.href).href`;
    let text = code;
    for (const at of places.reverse())
      text = `${text.slice(0, at)}(${own})${text.slice(at + "import.meta.url".length)}`;
    writeFileSync(file, text);
  }
}
