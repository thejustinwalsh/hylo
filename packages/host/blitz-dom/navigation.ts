// `location`, `history` and links. An app has one page: another place in it is only
// scrolled to, a new address of it starts the page again, and any other address
// opens in the player's browser.

export interface Navigator {
  /** Send an event to the window. */
  send(type: string, fields: object): void;
  /** Show the element of a fragment, or the top. */
  scroll(id: string): void;
  /** Open an address outside of the app. */
  open(url: string): void;
  /** Start the page again at an address. */
  load(href: string): void;
}

export function createNavigation(start: string, page: Navigator) {
  let url = new URL(start);
  const entries: { state: unknown; href: string }[] = [{ state: null, href: start }];
  let at = 0;

  /** Move to an address in the same page, and tell it. */
  const show = (href: string, state: unknown) => {
    const oldURL = url.href;
    url = new URL(href);
    page.send("popstate", { state });
    if (url.hash !== new URL(oldURL).hash) page.send("hashchange", { oldURL, newURL: url.href });
  };
  const enter = (target: URL, replace: boolean) => {
    const isNew = target.href !== url.href;
    if (isNew && !replace) entries.splice(++at, Infinity, { state: null, href: target.href });
    else entries[at] = { state: null, href: target.href };
    const oldURL = url.href;
    url = target;
    page.scroll(decodeURIComponent(target.hash.slice(1)));
    if (!isNew) return;
    page.send("popstate", { state: null });
    setTimeout(() => page.send("hashchange", { oldURL, newURL: target.href }));
  };
  /** Go where a link or a script says. */
  const go = (to: unknown, replace = false): void => {
    const target = URL.parse(String(to), url.href);
    if (!target) throw new DOMException(`'${to}' is not a valid address`, "SyntaxError");
    const withoutHash = (address: URL) => address.href.split("#")[0];
    if (target.href.includes("#") && withoutHash(target) === withoutHash(url)) enter(target, replace);
    else if (/^(mailto|tel):$/.test(target.protocol)) page.open(target.href);
    else if (/^https?:$/.test(target.protocol) && target.origin !== url.origin) page.open(target.href);
    else if (target.protocol !== url.protocol) {
      // Code in an address does nothing, and no page can open the player's files.
      if (target.protocol !== "javascript:") console.warn(`The app cannot open ${target.href}`);
    } else if (target.pathname === url.pathname || /(^|\/)(index\.html)?$/.test(target.pathname))
      page.load(target.href);
    else console.warn(`The app has one page, and cannot open ${target.href}`);
  };
  const part = (name: "hash" | "search") => ({
    get: () => url[name],
    set(value: string) {
      const target = new URL(url);
      target[name] = value;
      // An empty fragment is still a place in this page.
      if (name === "hash" && !target.hash) target.href = target.href.replace(/#?$/, "#");
      if (name === "search" || target.hash !== url.hash) go(target.href);
    },
    enumerable: true,
  });
  const location = Object.defineProperties(
    {
      assign: (to: unknown) => go(to),
      replace: (to: unknown) => go(to, true),
      reload: () => page.load(url.href),
      toString: () => url.href,
    },
    {
      href: { get: () => url.href, set: (to: unknown) => go(to), enumerable: true },
      hash: part("hash"),
      search: part("search"),
      ...Object.fromEntries(
        (["pathname", "protocol", "host", "hostname", "port", "origin"] as const).map((name) => [
          name,
          { get: () => url[name], enumerable: true },
        ]),
      ),
    },
  ) as unknown as Pick<Location, "href" | "hash" | "search" | "pathname" | "protocol" | "host" | "hostname" | "port" | "origin" | "assign" | "replace" | "reload" | "toString">;

  const entry = (state: unknown, to?: string | URL | null) => {
    if (to != null) url = new URL(to, url);
    return { state: structuredClone(state), href: url.href };
  };
  const step = (by = 0) => {
    if (!by) return page.load(url.href);
    const next = entries[at + by];
    if (!next) return;
    at += by;
    setTimeout(() => show(next.href, next.state));
  };
  const history = {
    scrollRestoration: "auto",
    get length() {
      return entries.length;
    },
    get state() {
      return entries[at]!.state;
    },
    pushState(state: unknown, _title?: string, to?: string | URL | null) {
      const next = entry(state, to);
      entries.splice(++at, Infinity, next);
    },
    replaceState(state: unknown, _title?: string, to?: string | URL | null) {
      entries[at] = entry(state, to);
    },
    go: step,
    back: () => step(-1),
    forward: () => step(1),
  };
  /** `window.open`. The new page is the browser's, so there is no window to give. */
  const open = (to: unknown = ""): null => {
    const target = String(to) && URL.parse(String(to), url.href);
    if (target && /^(https?|mailto|tel):$/.test(target.protocol)) page.open(target.href);
    else console.warn(`The app cannot open the window ${to}`);
    return null;
  };
  return { location, history, open, go };
}
