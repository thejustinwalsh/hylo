// Runs in the build, which gives `display` to the page.ts of a phone.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type Display = "fullscreen" | "standalone" | "minimal-ui" | "browser";
const displays: readonly unknown[] = ["fullscreen", "standalone", "minimal-ui", "browser"];

export type Orientation = "any" | "landscape" | "portrait";

/** The page's web app manifest, or undefined when it has none of its own. */
function manifestOf(page: string): Record<string, unknown> | undefined {
  const html = readFileSync(page, "utf8").replace(/<!--[^]*?-->/g, "");
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const value = (name: string) => {
      const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i");
      return found.exec(tag)?.slice(1).join("") ?? "";
    };
    const href = value("href");
    if (!value("rel").toLowerCase().split(/\s+/).includes("manifest") || !href) continue;
    if (/^[a-z][a-z+.-]*:|^\/\//i.test(href)) return undefined;
    const file = resolve(dirname(page), href.replace(/[?#].*/, "").replace(/^\//, "./"));
    try {
      return (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> | null) ?? {};
    } catch (error) {
      throw new Error(`${page} has a manifest that cannot be read: ${file}`, { cause: error });
    }
  }
  return undefined;
}
const word = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");

/**
 * The `display` of the page's web app manifest. It is "fullscreen" without a
 * manifest or a `display` that the standard knows, because games are most often so.
 * The web's own default is "browser".
 */
export function displayOf(page: string): Display {
  const display = word(manifestOf(page)?.display);
  return displays.includes(display) ? (display as Display) : "fullscreen";
}

/** The manifest's `orientation`, without its -primary or -secondary. */
export function orientationOf(page: string): Orientation {
  return (
    (/^(landscape|portrait)/.exec(word(manifestOf(page)?.orientation))?.[1] as Orientation) ?? "any"
  );
}

/** The name for a home screen, which has little room, or undefined without a manifest. */
export function shortNameOf(page: string): string | undefined {
  const { short_name, name } = manifestOf(page) ?? {};
  return [short_name, name].find(
    (each): each is string => typeof each === "string" && !!each.trim(),
  );
}
