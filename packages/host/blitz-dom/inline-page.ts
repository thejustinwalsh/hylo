import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { transformNativeCss } from "../dom-composition/native-css.mjs";

/** A page without styles still needs the rules that `transformNativeCss` adds, as for a dialog. */
export function withBaseStyles(html: string): string {
  if (/<style\b/i.test(html)) return html;
  const start = /^\s*(?:<!doctype[^>]*>\s*)?(?:<html\b[^>]*>\s*)?(?:<head\b[^>]*>)?/i.exec(html)![0];
  return `${start}<style>${transformNativeCss("").css}</style>${html.slice(start.length)}`;
}

/**
 * Reads a built page, inlines its stylesheets and takes out its module scripts.
 * Blitz has no network provider here, and the runtime loads the scripts itself.
 */
export function inlinePage(path: string) {
  const scripts: string[] = [];
  const local = (url: string) => {
    if (/^[a-z][a-z+.-]*:|^\/\//i.test(url))
      throw new Error(`${path} loads ${url} from the network`);
    return resolve(dirname(path), url.replace(/[?#].*/, "").replace(/^\//, "./"));
  };
  const attribute = (tag: string, name: string) =>
    new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i")
      .exec(tag)
      ?.slice(1)
      .find((value) => value !== undefined);
  // A stylesheet names its files from its own folder, and the page from another.
  const stylesheet = (file: string) =>
    readFileSync(file, "utf8").replace(
      /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi,
      (all, a?: string, b?: string, c?: string) => {
        const url = a ?? b ?? c ?? "";
        if (!url || /^(?:[a-z][a-z+.-]*:|\/\/|#)/i.test(url)) return all;
        const from = dirname(url.startsWith("/") ? path : file);
        const target = relative(dirname(path), resolve(from, url.replace(/^\//, "./")));
        return `url("${target}")`;
      },
    );
  const source = readFileSync(path, "utf8");
  const html = source
    .replace(/<script\b[^>]*>\s*<\/script>/gi, (tag) => {
      const src = attribute(tag, "src");
      if (src) scripts.push(local(src));
      return "";
    })
    .replace(/<link\b[^>]*>/gi, (tag) => {
      const href = attribute(tag, "href");
      if (attribute(tag, "rel")?.toLowerCase() !== "stylesheet" || !href) return "";
      // The build saved it, and the document reads it from there.
      if (/^https:/i.test(href)) return tag;
      return `<style>${stylesheet(local(href))}</style>`;
    })
    .replace(
      /(<style\b[^>]*>)([^]*?)<\/style>/gi,
      (_, open, css) => `${open}${transformNativeCss(css).css}</style>`,
    );
  return { html: withBaseStyles(html), scripts, title: /<title>([^<]*)/i.exec(source)?.[1]?.trim() || "Hylo" };
}
