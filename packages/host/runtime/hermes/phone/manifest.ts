// Runs in the build, which gives `display` to the page.ts of a phone.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type Display = "fullscreen" | "standalone" | "minimal-ui" | "browser";
const displays: readonly unknown[] = ["fullscreen", "standalone", "minimal-ui", "browser"];

/**
 * The `display` of the page's web app manifest. It is "fullscreen" without a
 * manifest or a `display` that the standard knows, because games are most often so.
 * The web's own default is "browser".
 */
export function displayOf(page: string): Display {
  const html = readFileSync(page, "utf8").replace(/<!--[^]*?-->/g, "");
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const value = (name: string) => {
      const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i");
      return found.exec(tag)?.slice(1).join("") ?? "";
    };
    const href = value("href");
    if (!value("rel").toLowerCase().split(/\s+/).includes("manifest") || !href) continue;
    if (/^[a-z][a-z+.-]*:|^\/\//i.test(href)) break;
    const file = resolve(dirname(page), href.replace(/[?#].*/, "").replace(/^\//, "./"));
    let display: unknown;
    try {
      display = JSON.parse(readFileSync(file, "utf8")).display;
    } catch (error) {
      throw new Error(`${page} has a manifest that cannot be read: ${file}`, { cause: error });
    }
    if (typeof display === "string") display = display.trim().toLowerCase();
    if (displays.includes(display)) return display as Display;
    break;
  }
  return "fullscreen";
}
