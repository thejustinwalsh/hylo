// Tells a page which elements are in view, for lazy loading and scroll effects.
import type { DomDocument, DomElement } from "./dom.ts";

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
const rect = ({ left, top, right, bottom }: Box) => {
  const [width, height] = [right - left, bottom - top];
  return { x: left, y: top, left, top, right, bottom, width, height };
};
const nothing = { left: 0, top: 0, right: 0, bottom: 0 };
const overlap = (a: Box, b: Box): Box => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

interface Entry {
  target: DomElement;
  time: number;
  isIntersecting: boolean;
  intersectionRatio: number;
  boundingClientRect: ReturnType<typeof rect>;
  intersectionRect: ReturnType<typeof rect>;
  rootBounds: ReturnType<typeof rect>;
}
interface Options {
  root?: DomElement | DomDocument | null;
  rootMargin?: string;
  threshold?: number | number[];
}

export class IntersectionObserver {
  readonly root: DomElement | DomDocument | null;
  readonly rootMargin: string;
  readonly thresholds: number[];
  readonly #margins: { value: number; unit: string }[];
  readonly #callback: (entries: Entry[], observer: IntersectionObserver) => void;
  /** Between which thresholds each element was last. -1 is out of view. */
  readonly #targets = new Map<DomElement, number | undefined>();
  #entries: Entry[] = [];

  constructor(callback: (entries: Entry[], observer: IntersectionObserver) => void, options: Options = {}) {
    this.#callback = callback;
    this.root = options.root ?? null;
    this.thresholds = [options.threshold ?? 0].flat().sort((a, b) => a - b);
    if (!this.thresholds.length) this.thresholds = [0];
    if (this.thresholds.some((value) => !(value >= 0 && value <= 1)))
      throw new RangeError("Threshold values must be numbers between 0 and 1");
    const parts = (options.rootMargin?.trim() || "0px").split(/\s+/).map((part) => {
      const [, value, unit] = /^([-+]?[\d.]+)(px|%)$/.exec(part) ?? [];
      if (!unit && !/^0$/.test(part))
        throw new DOMException("rootMargin must be specified in pixels or percent.", "SyntaxError");
      return { value: Number(value ?? 0), unit: unit ?? "px" };
    });
    const [top, right = top, bottom = top, left = right] = parts;
    this.#margins = [top!, right!, bottom!, left!];
    this.rootMargin = this.#margins.map(({ value, unit }) => value + unit).join(" ");
  }

  observe(target: DomElement): void {
    if (this.#targets.has(target)) return;
    this.#targets.set(target, undefined);
    target.ownerDocument.intersectionObservers.add(this);
  }
  unobserve(target: DomElement): void {
    this.#targets.delete(target);
    if (!this.#targets.size) target.ownerDocument.intersectionObservers.delete(this);
  }
  disconnect(): void {
    for (const target of this.#targets.keys())
      target.ownerDocument.intersectionObservers.delete(this);
    this.#targets.clear();
    this.#entries = [];
  }
  takeRecords(): Entry[] {
    return this.#entries.splice(0);
  }

  #bounds(document: DomDocument): Box {
    const root = this.root as DomElement | null;
    const isPage = !root || (root as unknown) === document;
    const box = isPage
      ? { left: 0, top: 0, right: document.width, bottom: document.height }
      : root.getBoundingClientRect();
    const [width, height] = [box.right - box.left, box.bottom - box.top];
    const [top, right, bottom, left] = this.#margins.map(({ value, unit }, i) =>
      unit === "%" ? (value / 100) * (i % 2 ? width : height) : value,
    ) as [number, number, number, number];
    return {
      left: box.left - left,
      top: box.top - top,
      right: box.right + right,
      bottom: box.bottom + bottom,
    };
  }
  check(document: DomDocument): void {
    const bounds = this.#bounds(document);
    for (const [target, last] of this.#targets) {
      const box = target.getBoundingClientRect();
      let seen = overlap(box, bounds);
      let inRoot = target.isConnected && target.checkVisibility();
      // What an element between the two cuts off is not in view.
      let parent = target.parentNode as DomElement | null;
      for (; inRoot && parent?.localName; parent = parent.parentNode as DomElement | null) {
        if (parent === this.root || parent === document.documentElement) break;
        if (parent !== document.body && document.computed(parent, "overflow") !== "visible")
          seen = overlap(seen, parent.getBoundingClientRect());
      }
      if (this.root && (this.root as unknown) !== document) inRoot &&= parent === this.root;
      const isIntersecting = inRoot && seen.right >= seen.left && seen.bottom >= seen.top;
      const area = box.width * box.height;
      const covered = isIntersecting ? (seen.right - seen.left) * (seen.bottom - seen.top) : 0;
      const ratio = area ? covered / area : Number(isIntersecting);
      const above = this.thresholds.findIndex((value) => value > ratio);
      const place = !isIntersecting ? -1 : above < 0 ? this.thresholds.length : above;
      if (place === last) continue;
      this.#targets.set(target, place);
      this.#entries.push({
        target,
        time: performance.now(),
        // In view, but less than the lowest threshold.
        isIntersecting: place > 0,
        intersectionRatio: ratio,
        boundingClientRect: rect(box),
        intersectionRect: rect(isIntersecting ? seen : nothing),
        rootBounds: rect(inRoot ? bounds : nothing),
      });
    }
    if (this.#entries.length) document.guard(() => this.#callback(this.takeRecords(), this));
  }
}
