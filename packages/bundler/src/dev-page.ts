// The page of a Vite dev server, as the app needs it: with its fonts and styles, and without its
// scripts, which the app loads itself. The dev app of each system reads it through this.
import { join } from "node:path";
import { transformNativeCss } from "../../host/dom-composition/native-css.mjs";
import { saveWebFonts, webFonts } from "./fonts.ts";

export interface ServedPage {
  title: string;
  html: string;
  /** The addresses of its scripts and styles, which are modules of the server. */
  scripts: string[];
}
export interface PageServer {
  page(): Promise<ServedPage>;
  /** The code of a module at a path of the server. */
  load(path: string): Promise<string>;
}

/** The page at `base`. Its web fonts go into `folder`. */
export function servePage(base: URL, folder: string, network = fetch): PageServer {
  async function get(url: URL | string, accept: string): Promise<Response> {
    const response = await network(url, { headers: { accept } });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response;
  }

  const told = new Set<string>();
  /** The document reads no network, so save the stylesheets and fonts that this text names. */
  async function fonts(text: string) {
    const { warnings } = await saveWebFonts(webFonts(text), folder, {
      originals: join(folder, "hylo-stylesheets"),
    });
    for (const warning of warnings) {
      if (!told.has(warning)) console.warn("hylo: " + warning);
      told.add(warning);
    }
  }

  /** CSS as Blitz needs it, with the files that it names inside it. */
  async function stylesheet(source: string, from: string): Promise<string> {
    let { css } = transformNativeCss(source);
    const names = new Set<string>();
    for (const [, a, b, c] of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi)) {
      const name = a ?? b ?? c ?? "";
      if (name && !/^(?:data:|https:|#)/i.test(name)) names.add(name);
    }
    for (const name of names) {
      const response = await get(new URL(name, from), "*/*");
      const type = response.headers.get("content-type") ?? "application/octet-stream";
      const data = Buffer.from(await response.arrayBuffer()).toString("base64");
      css = css.replaceAll(name, `data:${type};base64,${data}`);
    }
    return css;
  }

  const inline: string[] = [];
  const INLINE = "/@hylo-inline/";
  async function load(path: string): Promise<string> {
    const url = new URL(path, base).href;
    let code = path.startsWith(INLINE)
      ? inline[Number(path.slice(INLINE.length))]!
      : await (await get(url, "*/*")).text();
    await fonts(code);
    // Vite's module for a stylesheet holds its text.
    const css = /^const __vite__css = (".*")$/m.exec(code);
    if (css) {
      const text = await stylesheet(JSON.parse(css[1]!), url);
      code = code.replace(css[0], () => "const __vite__css = " + JSON.stringify(text));
    }
    // The terminal shows errors. The overlay needs custom elements.
    if (path.startsWith("/@vite/client"))
      code = code.replace(/^const enableOverlay = .*$/m, "const enableOverlay = false;");
    return code;
  }

  async function page(): Promise<ServedPage> {
    inline.length = 0;
    const source = await (await get(base, "text/html")).text();
    await fonts(source);
    const scripts: string[] = [];
    const attribute = (tag: string, name: string) =>
      new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i")
        .exec(tag)
        ?.slice(1)
        .find((value) => value !== undefined);
    let html = source
      .replace(/(<script\b[^>]*>)([^]*?)<\/script>/gi, (_, tag: string, code: string) => {
        const src = attribute(tag, "src");
        if (src) scripts.push(src);
        else if (attribute(tag, "type") === "module")
          scripts.push(INLINE + (inline.push(code) - 1));
        return "";
      })
      .replace(/<link\b[^>]*>/gi, (tag) => {
        const href = attribute(tag, "href");
        if (attribute(tag, "rel")?.toLowerCase() !== "stylesheet" || !href) return "";
        // As a module, it gets updates.
        if (!/^https:/.test(href)) scripts.push(href);
        else return tag;
        return "";
      });
    // The page needs the rules that the transform adds, as for a dialog. withBaseStyles of
    // blitz-dom/inline-page.ts does this in a build.
    if (!/<style\b/i.test(html))
      html = html.replace(
        /^\s*(?:<!doctype[^>]*>\s*)?(?:<html\b[^>]*>\s*)?(?:<head\b[^>]*>)?/i,
        (start) => start + "<style></style>",
      );
    for (const [all, open, css] of [...html.matchAll(/(<style\b[^>]*>)([^]*?)<\/style>/gi)]) {
      const text = await stylesheet(css!, base.href);
      html = html.replace(all, () => `${open}${text}</style>`);
    }
    const title = /<title>([^<]*)/i.exec(source)?.[1]?.trim() || "Hylo";
    return { title, html, scripts };
  }
  return { page, load };
}
