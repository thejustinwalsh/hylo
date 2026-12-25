// matchMedia on a phone: a finger, no hover, and the page's size. The style engine answers the rest.
import { makeEventTarget } from "ubrowser/core";

interface Page {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
}
/** What the engine takes from a desktop's mouse. */
const ofPointer = /^\((?:any-)?(?:pointer|hover)\b|^\(display-mode\b/;
const yes = new Set([
  "all",
  "screen",
  "(pointer:coarse)",
  "(any-pointer:coarse)",
  "(pointer)",
  "(any-pointer)",
  "(hover:none)",
  "(any-hover:none)",
  "(prefers-reduced-motion:no-preference)",
]);

/** Whether the style engine says that one media feature matches. */
type Engine = (feature: string) => boolean;
function feature(text: string, page: Page, display: string, engine?: Engine): boolean {
  const query = text.replace(/\s+/g, "");
  if (yes.has(query)) return true;
  if (query === `(display-mode:${display})`) return true;
  if (query === "(orientation:portrait)") return page.innerHeight >= page.innerWidth;
  if (query === "(orientation:landscape)") return page.innerHeight < page.innerWidth;
  const [, edge, name, number, unit] =
    /^\((min|max)-(width|height|device-width|device-height|resolution):([\d.]+)(px|em|rem|dppx)?\)$/.exec(
      query,
    ) ?? [];
  if (!edge) return !ofPointer.test(query) && !!engine?.(text);
  const limit = Number(number) * (unit === "em" || unit === "rem" ? 16 : 1);
  const size =
    name === "resolution"
      ? page.devicePixelRatio
      : name!.endsWith("width")
        ? page.innerWidth
        : page.innerHeight;
  return edge === "min" ? size >= limit : size <= limit;
}
/** Whether a list of media queries matches. An unknown feature does not. */
export function matches(media: string, page: Page, display: string, engine?: Engine): boolean {
  return media
    .toLowerCase()
    .split(",")
    .some((query) => {
      const text = query.trim().replace(/^only\s+/, "");
      const not = /^not\s+/.test(text);
      const all = text.replace(/^not\s+/, "").split(/\s+and\s+/);
      return all.every((part) => feature(part, page, display, engine)) !== not;
    });
}

/** `matchMedia`, whose lists follow the page's size. */
export function createMatchMedia(page: Page, display: string, engine?: Engine) {
  type List = { media: string; matches: boolean; onchange: ((event: unknown) => void) | null };
  const lists = new Set<WeakRef<List & ReturnType<typeof makeEventTarget>>>();
  // A page often keeps only its listener, and the list must stay for it.
  const heard = new Set<object>();
  const matchMedia = (media: string) => {
    const target = makeEventTarget();
    const listeners = new Set<unknown>();
    let onchange: List["onchange"] = null;
    const follow = () => void (listeners.size || onchange ? heard.add(list) : heard.delete(list));
    const list = {
      ...target,
      media,
      matches: matches(media, page, display, engine),
      get onchange() {
        return onchange;
      },
      set onchange(listener) {
        onchange = listener;
        follow();
      },
      addEventListener: ((type, listener, options) => {
        target.addEventListener(type, listener, options);
        listeners.add(listener);
        follow();
      }) as typeof target.addEventListener,
      removeEventListener: ((type, listener) => {
        target.removeEventListener(type, listener);
        listeners.delete(listener);
        follow();
      }) as typeof target.removeEventListener,
      addListener: (listener: () => void) => list.addEventListener("change", listener),
      removeListener: (listener: () => void) => list.removeEventListener("change", listener),
    };
    lists.add(new WeakRef(list));
    return list;
  };
  const resized = () => {
    for (const reference of lists) {
      const list = reference.deref();
      if (!list) lists.delete(reference);
      else if (matches(list.media, page, display, engine) !== list.matches) {
        list.matches = !list.matches;
        const event = Object.assign(new Event("change"), {
          media: list.media,
          matches: list.matches,
        });
        list.onchange?.(event);
        list.dispatchEvent(event as never);
      }
    }
  };
  return { matchMedia, resized };
}
