// The licenses of everything in an app. Machine code and bytecode keep no comments, so the app has
// them in a file.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fontNames } from "./font-names.ts";
import { OPEN_FONT_LICENSE } from "./open-font-license.ts";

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

const line = "#".repeat(78);
const section = (title: string, text: string) => `\n${line}\n${title}\n${line}\n\n${text.trim()}\n`;

function sectionOf(title: string, packages: readonly Package[]): string {
  const parts = packages.map(
    ({ name, version, license, texts }) =>
      `${"=".repeat(78)}\n${name} ${version}: ${license}\n${"=".repeat(78)}\n\n` +
      (texts.join("\n\n") || "The package has no license file."),
  );
  if (parts.length) parts.unshift(`\n${line}\n${title}\n${line}`);
  return parts.map((part) => part + "\n").join("\n");
}

/** What the page's fonts say about themselves: its own files, and those that fonts.ts saved. */
function fontSection(dist: string): string {
  const fonts = new Map<string, Set<string>>();
  const add = (bytes: Uint8Array, file: string) => {
    const names = fontNames(bytes);
    // In hylo-fonts there are stylesheets too.
    if (!names && file.startsWith("hylo-fonts")) return;
    const { family, copyright, license, licenseUrl } = names ?? {};
    const text =
      [copyright, license, licenseUrl].filter(Boolean).join("\n") ||
      "The font names no copyright and no license.";
    fonts.set(text, (fonts.get(text) ?? new Set()).add(family || file));
  };
  for (const name of readdirSync(dist, { recursive: true, encoding: "utf8" }).sort()) {
    const file = join(dist, name);
    if (/^hylo-fonts[\\/]|\.(?:ttf|otf|ttc|woff2?)$/i.test(name)) add(readFileSync(file), name);
    // Vite puts a small font into the CSS.
    else if (name.endsWith(".css"))
      for (const [, data] of readFileSync(file, "utf8").matchAll(
        /data:(?:application|font)\/[\w.+-]+;base64,([\w+/=]+)/g,
      ))
        add(Buffer.from(data!, "base64"), name);
  }
  if (!fonts.size) return "";
  const parts = [...fonts].map(
    ([text, families]) =>
      `${"=".repeat(78)}\n${[...families].join(", ")}\n${"=".repeat(78)}\n\n${text}\n`,
  );
  // Most fonts have only a link to it.
  if (parts.some((part) => /\bOFL\b|Open Font License/i.test(part)))
    parts.push(OPEN_FONT_LICENSE + "\n");
  return `\n${line}\nFonts in the page\n${line}\n\n` + parts.join("\n");
}
const pageSection = (dist: string) =>
  sectionOf("Packages in the page's scripts", packagesIn(dist)) + fontSection(dist);

/** One text: the licenses of the kit, and of the packages in the page's scripts. */
export function licensesOf(kit: string, dist: string): string {
  const own = join(kit, "licenses.txt");
  if (!existsSync(own))
    throw new Error(`${kit} has no licenses.txt, which each app needs. Make the kit again`);
  return readFileSync(own, "utf8") + pageSection(dist);
}

/** Where a platform package has the licenses of what native/licenses.mjs can name. */
export const PLATFORM_LICENSES = "THIRD-PARTY-LICENSES.txt";

/**
 * One text for a desktop app: the platform package's own list, SDL, the released wgpu-native, the
 * npm packages of the host by the files that Bun compiled, and those of the page's scripts.
 */
export function desktopLicenses(
  { libraries, wgpu }: { readonly libraries: string; readonly wgpu: string },
  inputs: readonly string[],
  dist: string,
): { text: string; missing: string[] } {
  const missing: string[] = [];
  const read = (file: string) => {
    if (existsSync(file)) return readFileSync(file, "utf8");
    missing.push(file);
    return "";
  };
  const own = dirname(libraries);
  const folders = new Set(inputs.flatMap((file) => packageOf(resolve(file)) ?? []));
  const host = [...folders].flatMap((folder) => readPackage(folder) ?? []);
  host.sort((a, b) => a.name.localeCompare(b.name));
  const text =
    "This app contains the software below. Each part comes with its own license.\n" +
    section("Hylo (https://github.com/thejustinwalsh/hylo)", read(join(own, "LICENSE"))) +
    section("SDL (https://github.com/libsdl-org/SDL)", read(join(own, "LICENSE-SDL3.txt"))) +
    section(
      "wgpu-native (https://github.com/gfx-rs/wgpu-native)",
      read(join(dirname(wgpu), "LICENSE-WGPU-NATIVE")),
    ) +
    "\n" +
    read(join(own, PLATFORM_LICENSES)) +
    sectionOf("Packages in Hylo's part of the app", host) +
    pageSection(dist);
  return { text, missing };
}
