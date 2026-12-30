// MutationObserver and ResizeObserver over the native document. A page pays for
// them only while it observes something.
import { observedSize, type DomDocument, type DomElement, type DomNode } from "./dom.ts";

export interface MutationOptions {
  attributes?: boolean;
  attributeFilter?: readonly string[];
  attributeOldValue?: boolean;
  childList?: boolean;
  characterData?: boolean;
  characterDataOldValue?: boolean;
  subtree?: boolean;
}
export interface Mutation {
  type: "attributes" | "childList" | "characterData";
  target: DomNode;
  attributeName: string | null;
  oldValue: string | null;
  addedNodes: DomNode[];
  removedNodes: DomNode[];
}
type Change = Pick<Mutation, "type" | "target"> & Partial<Mutation>;

export class MutationObserver {
  #callback: (records: Mutation[], observer: MutationObserver) => void;
  #targets = new Map<DomNode, MutationOptions>();
  #records: Mutation[] = [];
  #scheduled = false;

  constructor(callback: (records: Mutation[], observer: MutationObserver) => void) {
    this.#callback = callback;
  }

  observe(target: DomNode, options: MutationOptions = {}): void {
    const attributes =
      options.attributes ??
      (options.attributeFilter !== undefined || options.attributeOldValue !== undefined);
    const characterData = options.characterData ?? options.characterDataOldValue !== undefined;
    if (!attributes && !characterData && !options.childList)
      throw new TypeError("Observe attributes, childList or characterData");
    this.#targets.set(target, { ...options, attributes, characterData });
    target.ownerDocument.observers.add(this);
  }
  disconnect(): void {
    for (const target of this.#targets.keys()) target.ownerDocument.observers.delete(this);
    this.#targets.clear();
    this.#records = [];
  }
  takeRecords(): Mutation[] {
    return this.#records.splice(0);
  }

  /** Keep a change that this observer asked for. */
  notice(change: Change): void {
    let wanted = false;
    let old = false;
    for (let node: DomNode | null = change.target; node; node = node.parentNode) {
      const options = this.#targets.get(node);
      if (!options || !options[change.type] || (node !== change.target && !options.subtree))
        continue;
      const filter = options.attributeFilter;
      if (change.type === "attributes" && filter && !filter.includes(change.attributeName!))
        continue;
      wanted = true;
      old ||= !!(change.type === "attributes"
        ? options.attributeOldValue
        : options.characterDataOldValue);
    }
    if (!wanted) return;
    this.#records.push({
      attributeName: null,
      addedNodes: [],
      removedNodes: [],
      ...change,
      oldValue: old ? (change.oldValue ?? null) : null,
    });
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      const records = this.takeRecords();
      if (records.length) this.#callback(records, this);
    });
  }
}

export interface Resize {
  target: DomElement;
  contentRect: { x: number; y: number; width: number; height: number; top: number; left: number };
  borderBoxSize: { inlineSize: number; blockSize: number }[];
  contentBoxSize: { inlineSize: number; blockSize: number }[];
  devicePixelContentBoxSize: { inlineSize: number; blockSize: number }[];
}

export class ResizeObserver {
  #callback: (entries: Resize[], observer: ResizeObserver) => void;
  /** The last size that each element was reported with. */
  #targets = new Map<DomElement, readonly [number, number] | undefined>();

  constructor(callback: (entries: Resize[], observer: ResizeObserver) => void) {
    this.#callback = callback;
  }

  observe(target: DomElement): void {
    this.#targets.set(target, undefined);
    target.ownerDocument.resizeObservers.add(this);
  }
  unobserve(target: DomElement): void {
    this.#targets.delete(target);
    if (!this.#targets.size) target.ownerDocument.resizeObservers.delete(this);
  }
  disconnect(): void {
    for (const target of this.#targets.keys()) target.ownerDocument.resizeObservers.delete(this);
    this.#targets.clear();
  }

  /** Report the elements whose size changed. Padding and borders are not subtracted. */
  check(scale: number): void {
    const entries: Resize[] = [];
    for (const [target, last] of this.#targets) {
      const boxSize = observedSize(target);
      const width = boxSize[2]!;
      const height = boxSize[3]!;
      if (last && width === last[0] && height === last[1]) continue;
      this.#targets.set(target, [width, height]);
      const box = [{ inlineSize: width, blockSize: height }];
      entries.push({
        target,
        contentRect: { x: 0, y: 0, top: 0, left: 0, width, height },
        borderBoxSize: box,
        contentBoxSize: box,
        devicePixelContentBoxSize: [
          { inlineSize: Math.round(width * scale), blockSize: Math.round(height * scale) },
        ],
      });
    }
    if (entries.length) entries[0]!.target.ownerDocument.guard(() => this.#callback(entries, this));
  }
}

/** Run the size and view observers of a document, once in each frame. */
export function checkSizes(document: DomDocument, scale: number): void {
  for (const observer of [...document.resizeObservers]) observer.check(scale);
  for (const observer of [...document.intersectionObservers]) observer.check(document);
}
