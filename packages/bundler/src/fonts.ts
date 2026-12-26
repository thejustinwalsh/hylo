// Saves the web fonts of a page and its stylesheets from other servers, because the app loads
// neither from the network.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { transformNativeCss } from "../../host/dom-composition/native-css.mjs";
import { cssGaps, type Gap } from "./css-gaps.ts";

/** The file name for a URL: 64-bit FNV-1a. The host computes the same name. */
export function fontFile(url: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(url))
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, "0");
}

/** The https addresses of stylesheets and fonts. */
export interface WebFonts {
  readonly stylesheets: ReadonlySet<string>;
  readonly fonts: ReadonlySet<string>;
}

/** Whether Blitz reads this format. Without a hint, the end of the address names it. */
function readable(address: string, hint: string | undefined): boolean {
  if (hint !== undefined)
    return /^(?:collection|otf|ttf|(?:opentype|truetype|woff2?)(?:-variations)?)$/i.test(hint);
  return !/\.(?:eot|svg)(?:[?#]|$)/i.test(address);
}

/**
 * The stylesheets and fonts of other servers in the text of a built page: HTML, CSS, or a script
 * with CSS in its strings. `from` is the address of a stylesheet, for its relative addresses.
 */
export function webFonts(source: string, from?: string): WebFonts {
  const stylesheets = new Set<string>();
  const fonts = new Set<string>();
  const add = (to: Set<string>, address: string) => {
    // An address with a template value in it is not complete.
    if (address.includes("${") || !URL.canParse(address, from)) return;
    const url = new URL(address, from);
    if (url.protocol === "https:") to.add(url.href);
  };
  for (const [url] of source.matchAll(/https:\/\/fonts\.googleapis\.com\/css2?\?[^"'`\s<>\\)]+/g))
    add(stylesheets, url.replaceAll("&amp;", "&"));
  // In a script, the quotes of CSS can have a backslash.
  const text = source.replace(/\\(["'/])/g, "$1").replace(/\\[nrt]/g, " ");
  for (const [tag] of text.matchAll(/<link\b[^>]*>/gi)) {
    const href = /\shref\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1];
    if (href && /\srel\s*=\s*["']?stylesheet\b/i.test(tag))
      add(stylesheets, href.replaceAll("&amp;", "&"));
  }
  for (const [, a, b, c] of text.matchAll(
    /@import\s*(?:(?:url\(\s*)?(?:"([^"]*)"|'([^']*)')|url\(\s*([^"')\s]+))/gi,
  ))
    add(stylesheets, a ?? b ?? c!);
  for (const [, rule] of text.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    // As in a browser, the last list counts, and in it the first format that Blitz reads.
    const list = rule!.split(/(?:^|[;\s])src\s*:/i).slice(1);
    for (const [, a, b, c, hint] of (list.at(-1) ?? "").matchAll(
      /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)(?:\s*format\(\s*["']?([^"')\s]*)["']?\s*\))?/gi,
    )) {
      const address = a ?? b ?? c ?? "";
      if (!readable(address, hint)) continue;
      add(fonts, address);
      break;
    }
  }
  return { stylesheets, fonts };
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

const withoutComments = (css: string) => css.replace(/\/\*[^]*?\*\//g, "");
/** What CSS has besides fonts and imports. */
const rulesOf = (css: string): string =>
  withoutComments(css)
    .replace(/@font-face\s*\{[^}]*\}/gi, "")
    .replace(/@(?:import|charset)\s*(?:"[^"]*"|'[^']*'|url\([^)]*\))[^;]*(?:;|$)/gi, "")
    .trim();

/** The addresses of the pictures in the rules of a stylesheet that was at `from`. */
function pictures(rules: string, from: string): string[] {
  const found: string[] = [];
  for (const [, a, b, c] of rules.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi)) {
    const address = a ?? b ?? c ?? "";
    if (address && !/^(?:data:|#)/i.test(address) && URL.canParse(address, from))
      found.push(new URL(address, from).href);
  }
  return found;
}

export interface SavedFonts {
  /** The number of web font files in the app. */
  readonly count: number;
  /** What the app lacks, and why. */
  readonly warnings: readonly string[];
  /** What the stylesheets use that Blitz cannot do. */
  readonly gaps: readonly Gap[];
}

/**
 * Save these stylesheets, what they import, and all fonts to `directory/hylo-fonts`. What does not
 * load leaves the others there. Blitz reads the files by itself, so a stylesheet with rules is
 * translated for it. With `originals`, a folder for the stylesheets as they came, a later call
 * needs no network and still translates them afresh.
 */
export async function saveWebFonts(
  found: WebFonts,
  directory: string,
  { load = download, originals }: { load?: typeof download; originals?: string } = {},
): Promise<SavedFonts> {
  const folder = join(directory, "hylo-fonts");
  const read = (path: string) => (existsSync(path) ? readFileSync(path) : undefined);
  const write = (parent: string, url: string, content: string | Uint8Array) => {
    mkdirSync(parent, { recursive: true });
    writeFileSync(join(parent, fontFile(url)), content);
  };
  const why = (url: string, error: unknown) => {
    const text = error instanceof Error ? error.message : String(error);
    return text.includes(url) ? text : `${url}: ${text}`;
  };
  const noStyles: string[] = [];
  const noFonts: string[] = [];
  const notTranslated: string[] = [];
  const noPictures = new Set<string>();
  const gaps: Gap[] = [];

  async function stylesheet(url: string): Promise<string | undefined> {
    const saved = read(join(folder, fontFile(url)))?.toString();
    if (saved !== undefined && !rulesOf(saved)) return saved;
    let css = originals && read(join(originals, fontFile(url)))?.toString();
    if (css === undefined)
      try {
        css = new TextDecoder().decode(await load(url));
      } catch (error) {
        // Google's have only fonts. What another one has is not known.
        (new URL(url).host === "fonts.googleapis.com" ? noFonts : noStyles).push(why(url, error));
        return undefined;
      }
    const rules = rulesOf(css);
    if (rules && originals) write(originals, url, css);
    let translated = css;
    if (rules)
      try {
        translated = transformNativeCss(css).css;
      } catch (error) {
        // Like a browser, Blitz leaves out only what it cannot read.
        notTranslated.push(why(url, error));
      }
    write(folder, url, translated);
    for (const each of pictures(rules, url)) noPictures.add(each);
    if (rules) gaps.push(...cssGaps(css, url));
    return css;
  }
  async function font(url: string): Promise<void> {
    if (existsSync(join(folder, fontFile(url)))) return;
    try {
      write(folder, url, await load(url));
    } catch (error) {
      noFonts.push(why(url, error));
    }
  }

  const fonts = new Set(found.fonts);
  // The loop also visits what it adds to the set.
  const stylesheets = new Set(found.stylesheets);
  for (const url of stylesheets) {
    const css = await stylesheet(url);
    if (css === undefined) continue;
    const inside = webFonts(withoutComments(css), url);
    for (const each of inside.stylesheets) stylesheets.add(each);
    for (const each of inside.fonts) fonts.add(each);
  }
  await Promise.all([...fonts].map(font));
  const count = [...fonts].filter((url) => existsSync(join(folder, fontFile(url)))).length;
  const warnings: string[] = [];
  if (noStyles.length)
    warnings.push(
      `styles of the page, and any web fonts in them, are missing in the app: ${noStyles.join(", ")}`,
    );
  if (notTranslated.length)
    warnings.push(
      `stylesheets with a syntax error are not adapted to the app, and can look different: ${notTranslated.join(", ")}`,
    );
  if (noFonts.length) warnings.push(`web fonts are missing in the app: ${noFonts.join(", ")}`);
  if (noPictures.size)
    warnings.push(
      `the app does not have the images that stylesheets from the network name: ${[...noPictures].join(", ")}`,
    );
  return { count, warnings, gaps };
}

/** Save the web fonts of the page in `dist` to `dist/hylo-fonts`. */
export async function saveFonts(dist: string, load = download): Promise<SavedFonts> {
  const stylesheets = new Set<string>();
  const fonts = new Set<string>();
  for (const file of readdirSync(dist, { recursive: true, encoding: "utf8" }))
    if ([".html", ".js", ".css"].includes(extname(file))) {
      const found = webFonts(readFileSync(join(dist, file), "utf8"));
      for (const url of found.stylesheets) stylesheets.add(url);
      for (const url of found.fonts) fonts.add(url);
    }
  return saveWebFonts({ stylesheets, fonts }, dist, { load });
}
