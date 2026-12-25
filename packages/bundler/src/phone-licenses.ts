// The licenses of everything in a phone app. Machine code and bytecode keep no comments, so the
// app has them in a file.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

interface Package {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly texts: readonly string[];
}

/** The npm package that a file belongs to. */
function packageOf(file: string): string | undefined {
  const at = file.lastIndexOf(`${sep}node_modules${sep}`);
  if (at < 0) return undefined;
  const [first, second] = file.slice(at + 14).split(sep);
  if (!first || first.startsWith(".")) return undefined;
  return join(file.slice(0, at + 14), first, first.startsWith("@") ? (second ?? "") : "");
}

function readPackage(folder: string): Package | undefined {
  const file = join(folder, "package.json");
  if (!existsSync(file)) return undefined;
  const { name, version, license } = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    unknown
  >;
  // Old packages have an object here.
  const kind = typeof license === "object" ? (license as { type?: string } | null)?.type : license;
  return {
    name: String(name),
    version: String(version),
    license: typeof kind === "string" ? kind : "no license named",
    texts: readdirSync(folder, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() && /^(?:licen[cs]e|copying|notice|unlicense|copyright)/i.test(entry.name),
      )
      .map((entry) => readFileSync(join(folder, entry.name), "utf8").trim()),
  };
}

/** The packages in a build's scripts, by its source maps. These cover the workers too. */
export function packagesIn(dist: string): Package[] {
  const folders = new Set<string>();
  for (const name of readdirSync(dist, { recursive: true, encoding: "utf8" })) {
    if (!/\.(?:m?js|cjs)\.map$/.test(name)) continue;
    const file = join(dist, name);
    const { sources = [], sourceRoot = "" } = JSON.parse(readFileSync(file, "utf8")) as {
      sources?: (string | null)[];
      sourceRoot?: string;
    };
    for (const source of sources) {
      const folder = source && packageOf(resolve(dirname(file), sourceRoot, source));
      if (folder) folders.add(folder);
    }
  }
  const packages = new Map<string, Package>();
  for (const folder of folders) {
    const found = readPackage(folder);
    if (found) packages.set(`${found.name} ${found.version}`, found);
  }
  return [...packages].sort(([a], [b]) => a.localeCompare(b)).map(([, found]) => found);
}

/** One text: the licenses of the kit, and of the packages in the page's scripts. */
export function licensesOf(kit: string, dist: string): string {
  const own = join(kit, "licenses.txt");
  if (!existsSync(own))
    throw new Error(`${kit} has no licenses.txt, which each app needs. Make the kit again`);
  const packages = packagesIn(dist);
  const line = "#".repeat(78);
  const parts = packages.map(
    ({ name, version, license, texts }) =>
      `${"=".repeat(78)}\n${name} ${version}: ${license}\n${"=".repeat(78)}\n\n` +
      (texts.join("\n\n") || "The package has no license file."),
  );
  if (parts.length) parts.unshift(`\n${line}\nPackages in the page's scripts\n${line}`);
  return readFileSync(own, "utf8") + parts.map((part) => part + "\n").join("\n");
}
