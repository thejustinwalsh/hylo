// The build's `preload` option: puts images from other servers into the app, under the
// addresses that the page has for them.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { download, fontFile } from "./fonts.ts";

/** Checks the addresses of the option. A `*` in one stands for any text. */
export function checkPreload(addresses: readonly string[]): void {
  for (const address of addresses)
    if (!/^https?:\/\/[^/*\s]+\//i.test(address) || !URL.canParse(address))
      throw new Error(
        `preload: "${address}" is not a complete address. Write it like https://cdn.example.com/logo.png or https://cdn.example.com/art/*.`,
      );
}

/** The addresses in the text of a built page. One with a template value in it is not complete. */
export function addresses(source: string): string[] {
  const text = source.replace(/\\\//g, "/").replaceAll("&amp;", "&");
  return [...text.matchAll(/https?:\/\/[^\s"'`<>\\()]+/g)].flatMap(([url]) =>
    url.includes("${") || !URL.canParse(url) ? [] : [new URL(url).href],
  );
}

/**
 * Which of the known addresses an address with `*` means. Not a folder: a script can have one,
 * to which it adds the names of files.
 */
export function matching(pattern: string, known: Iterable<string>): string[] {
  const parts = pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const whole = new RegExp(`^${parts.join(".*")}$`);
  return [...known].filter((url) => whole.test(url) && !new URL(url).pathname.endsWith("/"));
}

/** What the runtime decodes, by the first bytes. Servers name types and endings wrongly. */
export function isImage(bytes: Uint8Array): boolean {
  const start = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
  return (
    /^(?:\x89PNG|\xff\xd8\xff|GIF8|BM|RIFF[^]{4}WEBP|[^]{4}ftypavi|\0\0\x01\0)/.test(start) ||
    /^\s*(?:\xef\xbb\xbf)?(?:<\?xml[^>]*>|<!--[^]*?-->|<!DOCTYPE svg[^>]*>|\s)*<svg\b/i.test(start)
  );
}

export interface Preloaded {
  readonly count: number;
  readonly bytes: number;
  readonly warnings: readonly string[];
}

/**
 * Save the images of these addresses in `dist`. `requested` has what the page asked other
 * servers for in Chrome. An address without `*` that does not load stops the build.
 */
export async function preload(
  wanted: readonly string[],
  dist: string,
  requested: readonly string[],
  load = download,
): Promise<Preloaded> {
  const known = new Set(requested);
  for (const file of readdirSync(dist, { recursive: true, encoding: "utf8" }))
    if ([".html", ".js", ".css", ".json"].includes(extname(file)))
      for (const url of addresses(readFileSync(join(dist, file), "utf8"))) known.add(url);
  const folder = join(dist, "hylo-fonts");
  const warnings: string[] = [];
  const exact = new Set<string>();
  const found = new Set<string>();
  for (const each of wanted)
    if (each.includes("*")) {
      const urls = matching(each, known);
      if (!urls.length) warnings.push(`preload: the build found no address like ${each}`);
      for (const url of urls) found.add(url);
    } else exact.add(new URL(each).href);
  const files: Record<string, string> = {};
  let bytes = 0;
  const save = async (url: string) => {
    const file = await load(url);
    if (!isImage(file)) throw new Error(`${url} is not an image`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, fontFile(url)), file);
    files[url] = fontFile(url);
    bytes += file.length;
  };
  const queue = [...new Set([...exact, ...found])];
  // Some servers refuse many requests at once.
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let url = queue.shift(); url !== undefined; url = queue.shift())
        try {
          await save(url);
        } catch (error) {
          const text = `preload: ${error instanceof Error ? error.message : String(error)}`;
          if (exact.has(url)) throw new Error(text);
          warnings.push(text);
        }
    }),
  );
  const count = Object.keys(files).length;
  // dom.ts of the host reads this. Blitz finds the files by their names.
  if (count) writeFileSync(join(folder, "preload.json"), JSON.stringify(files));
  return { count, bytes, warnings };
}

/** Where bake.mjs writes the addresses of the page's requests to other servers. */
export const requestsOf = (file: string): string[] =>
  existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as string[]) : [];
