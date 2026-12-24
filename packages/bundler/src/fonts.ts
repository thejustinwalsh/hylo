// Saves the Google Fonts that a page loads, because the app does not load
// styles or fonts from the network.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

/** The file name for a URL: 64-bit FNV-1a. The host computes the same name. */
export function fontFile(url: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(url))
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, "0");
}

/** The Google Fonts stylesheets that are named in the text of a built page. */
export function fontStylesheets(source: string): string[] {
  const urls = source.match(/https:\/\/fonts\.googleapis\.com\/css2?\?[^"'`\s<>\\)]+/g) ?? [];
  // A URL with a template value in it is not complete.
  const complete = urls.filter((url) => !url.includes("${"));
  return [...new Set(complete.map((url) => new URL(url.replaceAll("&amp;", "&")).href))];
}

async function download(url: string): Promise<Uint8Array> {
  // Google sends TrueType files to a client that it does not know.
  const response = await fetch(url, {
    headers: { "user-agent": "hylo" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Save the fonts of the page in `dist` to `dist/hylo-fonts`. Returns the font count. */
export async function saveFonts(dist: string, load = download): Promise<number> {
  const urls = new Set<string>();
  for (const file of readdirSync(dist, { recursive: true, encoding: "utf8" }))
    if ([".html", ".js", ".css"].includes(extname(file)))
      for (const url of fontStylesheets(readFileSync(join(dist, file), "utf8"))) urls.add(url);
  return saveStylesheets(urls, dist, load);
}

/** Save these stylesheets and the fonts that they name to `folder/hylo-fonts`. */
export async function saveStylesheets(
  urls: Iterable<string>,
  directory: string,
  load = download,
): Promise<number> {
  const folder = join(directory, "hylo-fonts");
  const fonts = new Set<string>();
  for (const url of urls) {
    mkdirSync(folder, { recursive: true });
    const css = await load(url);
    writeFileSync(join(folder, fontFile(url)), css);
    for (const [, font] of new TextDecoder().decode(css).matchAll(/url\(["']?([^"')]+)/g))
      fonts.add(new URL(font!, url).href);
  }
  await Promise.all(
    [...fonts].map(async (font) => writeFileSync(join(folder, fontFile(font)), await load(font))),
  );
  return fonts.size;
}
