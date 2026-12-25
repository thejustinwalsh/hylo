// Runs in the build. It has no import, so that page.ts can use it too.

/** The content of the page's `<meta>` of this name. */
export function meta(html: string, name: string): string {
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const value = (key: string) =>
      new RegExp(`\\b${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).join("");
    if (value("name")?.toLowerCase() === name) return value("content") ?? "";
  }
  return "";
}

/** Whether the page asks for the whole display, also under its cutouts. */
export const covers = (html: string): boolean =>
  /viewport-fit\s*=\s*cover/i.test(meta(html, "viewport"));

/**
 * What to tell the developer when the page goes under the display's cutouts and nothing in
 * it keeps clear of the one at the top. `html` has the page's styles inline, and `scripts`
 * can write styles too.
 */
export function safeAreaWarning(html: string, scripts: readonly string[] = []): string | undefined {
  if (!covers(html) || [html, ...scripts].some((text) => text.includes("safe-area-inset-top")))
    return undefined;
  return (
    "The page has viewport-fit=cover, so on a phone it goes under the camera cutout, and none of " +
    "its styles use safe-area-inset-top. Add `padding-top: env(safe-area-inset-top)` to what is " +
    "at the top of the page, or build with `safeArea: true` (--safe-area) to keep the whole page " +
    "clear of the cutout."
  );
}
