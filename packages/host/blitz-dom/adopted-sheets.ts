// `new CSSStyleSheet()` and `document.adoptedStyleSheets`. The engine reads a sheet from a
// style element, so each of these has one after the page's root, where nothing shows it.
// That is also their place in the cascade: after every sheet of the page.
import type { DomDocument, DomElement } from "./dom.ts";
import { type CssSheet, isConstructed } from "./style-sheets.ts";

export class AdoptedSheets {
  readonly #document: DomDocument;
  /** The style elements, by their handles. */
  readonly #holders = new Set<number>();
  /** Every constructed sheet, in the order of the style elements. */
  #placed: CssSheet[] = [];
  #list: CssSheet[] = [];
  #shown = this.#watch(this.#list);

  constructor(document: DomDocument) {
    this.#document = document;
  }
  /** Makes the style element of a new sheet. */
  hold(sheet: CssSheet, media: string): DomElement {
    const holder = this.#document.createElement("style");
    if (media) holder.setAttribute("media", media);
    this.#holders.add(holder.handle);
    this.#placed.push(sheet);
    this.#document.root.appendChild(holder);
    return holder;
  }
  /** The nodes that a page can see. */
  visible<T extends { readonly handle: number }>(nodes: T[]): T[] {
    return this.#holders.size ? nodes.filter(({ handle }) => !this.#holders.has(handle)) : nodes;
  }
  has = (sheet: CssSheet): boolean => this.#list.includes(sheet);

  get list(): CssSheet[] {
    return this.#shown;
  }
  set list(sheets: Iterable<CssSheet>) {
    const list = Array.from(sheets, (sheet) => this.#check(sheet));
    this.#list = list;
    this.#shown = this.#watch(list);
    this.#apply();
  }
  #check(sheet: unknown): CssSheet {
    if (!isConstructed(sheet)) {
      if (sheet && typeof sheet === "object" && "cssRules" in sheet)
        throw new DOMException("Only a sheet from new CSSStyleSheet() can be adopted", "NotAllowedError");
      throw new TypeError("This is not a CSSStyleSheet");
    }
    return sheet;
  }
  /** A page can also push to the list, or write to one of its places. */
  #watch(list: CssSheet[]): CssSheet[] {
    return new Proxy(list, {
      set: (target, key, value) => {
        const isPlace = typeof key === "string" && /^\d+$/.test(key);
        const done = Reflect.set(target, key, isPlace ? this.#check(value) : value);
        // In the middle of a splice a sheet can be there twice, which changes nothing.
        if (target === this.#list) this.#apply();
        return done;
      },
      deleteProperty: (target, key) => {
        const done = Reflect.deleteProperty(target, key);
        if (target === this.#list) this.#apply();
        return done;
      },
    });
  }
  #apply(): void {
    // A sheet that is there twice counts at its last place.
    const wanted = this.#list.filter((sheet, at) => sheet && this.#list.lastIndexOf(sheet) === at);
    const places = wanted.map((sheet) => this.#placed.indexOf(sheet));
    if (places.some((place, at) => at > 0 && place < places[at - 1]!)) {
      const moved = new Set(wanted);
      this.#placed = [...this.#placed.filter((sheet) => !moved.has(sheet)), ...wanted];
      for (const sheet of wanted) sheet.moveTo(this.#document.root);
    }
    for (const sheet of this.#placed) sheet.refresh();
  }
}
