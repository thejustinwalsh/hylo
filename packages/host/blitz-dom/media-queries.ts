// `matchMedia`, answered by the engine that applies the page's `@media` rules.
import type { DomDocument } from "./dom.ts";
import { eventClasses } from "./browser-state.ts";

type Listener = ((event: Event) => void) | null;

export class MediaQueryList extends EventTarget {
  onchange: Listener = null;
  readonly media: string;
  #matches: boolean;
  readonly #queries: MediaQueries;
  constructor(queries: MediaQueries, query: string) {
    super();
    this.#queries = queries;
    [this.media, this.#matches] = queries.document.media(query);
  }
  get matches(): boolean {
    return (this.#matches = this.#queries.document.media(this.media)[1]);
  }
  override addEventListener(...args: Parameters<EventTarget["addEventListener"]>): void {
    this.#queries.watch(this);
    super.addEventListener(...args);
  }
  addListener(listener: Listener): void {
    if (listener) this.addEventListener("change", listener);
  }
  removeListener(listener: Listener): void {
    if (listener) this.removeEventListener("change", listener);
  }
  /** Tell the page when the answer has changed. */
  check(): void {
    const before = this.#matches;
    const { matches, media } = this;
    if (matches === before) return;
    const event = new eventClasses.MediaQueryListEvent("change", { matches, media });
    this.onchange?.(event);
    this.dispatchEvent(event);
  }
}

export class MediaQueries {
  /** A page can keep the list only by its listener. */
  readonly #lists = new Set<MediaQueryList>();
  readonly #weak = new Set<WeakRef<MediaQueryList>>();
  constructor(readonly document: DomDocument) {}
  match = (query: string): MediaQueryList => {
    const list = new MediaQueryList(this, String(query));
    this.#weak.add(new WeakRef(list));
    return list;
  };
  watch(list: MediaQueryList): void {
    this.#lists.add(list);
  }
  /** The window or the system's colors changed. */
  check(): void {
    for (const ref of this.#weak) {
      const list = ref.deref();
      if (list) list.check();
      else this.#weak.delete(ref);
    }
  }
}
