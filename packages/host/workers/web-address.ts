// The address that the game has on the web, when the build names it with `webAddress`. The page
// then sees that address, and the app answers from its own files where it has them. Each
// JavaScript engine of an app has its own copy of this, for the page or for one worker.
interface Web {
  /** The page's address, and the folder that it is in. */
  readonly page: string;
  readonly folder: string;
  readonly origin: string;
  /** The files beside the page, such as "art/a.png". */
  readonly files: ReadonlySet<string>;
}
let web: Web | undefined;

export function useWebAddress(page: string | undefined, files: readonly string[] = []): void {
  web =
    page === undefined
      ? undefined
      : {
          page,
          folder: new URL(".", page).href,
          origin: new URL(page).origin,
          files: new Set(files),
        };
}
/** The page's address on the web, or undefined when the build has none. */
export const webPage = (): string | undefined => web?.page;

const folderOf = (base: string) => new URL(".", base).href;

/** The address on the web of a file of the app. Any other address stays. `base` is the page's file. */
export function onWeb(href: string, base: string): string {
  if (!web || !base.startsWith("file:")) return href;
  if (href.split(/[?#]/)[0] === base) return web.page + href.slice(base.length);
  const folder = folderOf(base);
  return href.startsWith(folder) ? web.folder + href.slice(folder.length) : href;
}

/** The app's own address for one below the game's address on the web. Any other address stays. */
export function inApp(href: string, base: string): string {
  return web && href.startsWith(web.folder)
    ? folderOf(base) + href.slice(web.folder.length)
    : href;
}

function has(href: string): boolean {
  if (!web || !href.startsWith(web.folder)) return false;
  const path = href.slice(web.folder.length).replace(/[?#].*$/, "");
  try {
    return web.files.has(decodeURIComponent(path));
  } catch {
    return false;
  }
}

/**
 * Where a request goes: to the app's own file if it has it, and else to the server. `from` is
 * the address of the page or worker that asks. A path from the root is first one from the
 * app's folder, as in an app without a web address.
 */
export function sourceOf(address: string | URL, from: string, base: string): string {
  const text = String(address);
  if (web && /^\/(?!\/)/.test(text)) {
    const beside = new URL("." + text, web.folder).href;
    if (has(beside)) return inApp(beside, base);
  }
  const { href } = new URL(text, onWeb(from, base));
  return has(href) ? inApp(href, base) : href;
}

/** What a browser would send as `Origin`, or undefined where it sends none. */
export function originFor(address: string, method = "GET"): string | undefined {
  if (!web) return undefined;
  const { origin, protocol } = new URL(address);
  if (/^wss?:$/.test(protocol)) return web.origin;
  if (!/^https?:$/.test(protocol)) return undefined;
  return origin === web.origin && (method === "GET" || method === "HEAD") ? undefined : web.origin;
}
