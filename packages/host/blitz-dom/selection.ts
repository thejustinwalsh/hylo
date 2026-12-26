// `document.createRange` and `getSelection`. Blitz selects text with the pointer, paints it
// and copies it. These give scripts the same selection.
import { type DomDocument, type DomElement, DomFragment, DomNode, DomText } from "./dom.ts";

/** A place between two characters of a text, or between two children of an element. */
export interface Point {
  node: DomNode;
  offset: number;
}

const lengthOf = (node: DomNode) =>
  node instanceof DomText ? node.length : node.childNodes.length;
const indexOf = (node: DomNode) => node.parentNode!.childNodes.indexOf(node);

/** Below zero when `a` comes first. */
function compare(a: Point, b: Point): number {
  if (a.node === b.node) return Math.sign(a.offset - b.offset);
  // The child that leads to the other point tells on which side of it this one is.
  const inside = (outer: Point, inner: Point) => {
    let child = inner.node;
    while (child.parentNode && child.parentNode !== outer.node) child = child.parentNode;
    return child.parentNode ? (outer.offset <= indexOf(child) ? -1 : 1) : 0;
  };
  return (
    inside(a, b) || -inside(b, a) || (a.node.compareDocumentPosition(b.node) & 4 ? -1 : 1)
  );
}

function* textsIn(node: DomNode): Generator<DomText> {
  if (node instanceof DomText) {
    if (node.nodeType === 3) yield node;
  } else for (const child of node.childNodes) yield* textsIn(child);
}

export class Range {
  static readonly START_TO_START = 0;
  static readonly START_TO_END = 1;
  static readonly END_TO_END = 2;
  static readonly END_TO_START = 3;
  #start: Point;
  #end: Point;
  /** @internal Set by the selection that shows this range. */
  changed?: () => void;

  constructor(readonly document: DomDocument) {
    this.#start = this.#end = { node: document.root, offset: 0 };
  }
  get startContainer() {
    return this.#start.node;
  }
  get startOffset() {
    return this.#start.offset;
  }
  get endContainer() {
    return this.#end.node;
  }
  get endOffset() {
    return this.#end.offset;
  }
  get collapsed() {
    return this.#start.node === this.#end.node && this.#start.offset === this.#end.offset;
  }
  get commonAncestorContainer(): DomNode {
    let node = this.#start.node;
    while (!node.contains(this.#end.node)) node = node.parentNode!;
    return node;
  }
  #point(node: DomNode, offset: number): Point {
    if (!(node instanceof DomNode)) throw new TypeError("The container is not a node.");
    if (offset < 0 || offset > lengthOf(node))
      throw new DOMException("The offset is larger than the node's length.", "IndexSizeError");
    return { node, offset };
  }
  #outside(node: DomNode, after: number): [DomNode, number] {
    const parent = node.parentNode;
    if (!parent) throw new DOMException("The node has no parent.", "InvalidNodeTypeError");
    return [parent, indexOf(node) + after];
  }
  setStart(node: DomNode, offset: number): void {
    this.#start = this.#point(node, offset);
    if (node.getRootNode() !== this.#end.node.getRootNode() || compare(this.#start, this.#end) > 0)
      this.#end = this.#start;
    this.changed?.();
  }
  setEnd(node: DomNode, offset: number): void {
    this.#end = this.#point(node, offset);
    if (node.getRootNode() !== this.#start.node.getRootNode() || compare(this.#start, this.#end) > 0)
      this.#start = this.#end;
    this.changed?.();
  }
  setStartBefore(node: DomNode) {
    this.setStart(...this.#outside(node, 0));
  }
  setStartAfter(node: DomNode) {
    this.setStart(...this.#outside(node, 1));
  }
  setEndBefore(node: DomNode) {
    this.setEnd(...this.#outside(node, 0));
  }
  setEndAfter(node: DomNode) {
    this.setEnd(...this.#outside(node, 1));
  }
  collapse(toStart = false): void {
    if (toStart) this.#end = this.#start;
    else this.#start = this.#end;
    this.changed?.();
  }
  selectNode(node: DomNode): void {
    this.setStartBefore(node);
    this.setEndAfter(node);
  }
  selectNodeContents(node: DomNode): void {
    this.setStart(node, 0);
    this.setEnd(node, lengthOf(node));
  }
  cloneRange(): Range {
    const range = new Range(this.document);
    range.#start = this.#start;
    range.#end = this.#end;
    return range;
  }
  detach(): void {}
  compareBoundaryPoints(how: number, other: Range): number {
    const mine = how === Range.START_TO_START || how === Range.END_TO_START;
    const theirs = how === Range.START_TO_START || how === Range.START_TO_END;
    return compare(mine ? this.#start : this.#end, theirs ? other.#start : other.#end);
  }
  comparePoint(node: DomNode, offset: number): number {
    const point = this.#point(node, offset);
    if (compare(point, this.#start) < 0) return -1;
    return compare(point, this.#end) > 0 ? 1 : 0;
  }
  isPointInRange(node: DomNode, offset: number): boolean {
    return node.getRootNode() === this.#start.node.getRootNode() && !this.comparePoint(node, offset);
  }
  intersectsNode(node: DomNode): boolean {
    if (node.getRootNode() !== this.#start.node.getRootNode()) return false;
    if (!node.parentNode) return true;
    const [parent, offset] = this.#outside(node, 0);
    return (
      compare({ node: parent, offset }, this.#end) < 0 &&
      compare({ node: parent, offset: offset + 1 }, this.#start) > 0
    );
  }
  /** @internal The texts of this range with the part of each. */
  *texts(): Generator<[text: DomText, start: number, end: number]> {
    for (const text of textsIn(this.commonAncestorContainer)) {
      if (compare({ node: text, offset: text.length }, this.#start) < 0) continue;
      if (compare({ node: text, offset: 0 }, this.#end) > 0) return;
      const start = text === this.#start.node ? this.#start.offset : 0;
      yield [text, start, text === this.#end.node ? this.#end.offset : text.length];
    }
  }
  toString(): string {
    let result = "";
    for (const [text, start, end] of this.texts()) result += text.data.slice(start, end);
    return result;
  }

  /** Put the content into `target`, as copies or as the nodes themselves. */
  #take(into: DomNode | undefined, node: DomNode, remove: boolean, start?: Point, end?: Point) {
    const children = node.childNodes;
    const place = (point: Point | undefined, none: number): [number, DomNode | undefined] => {
      if (!point) return [none, undefined];
      if (point.node === node) return [point.offset, undefined];
      const at = children.findIndex((child) => child.contains(point.node));
      return [at, children[at]];
    };
    const [from, first] = place(start, 0);
    const [to, last] = place(end, children.length);
    for (const child of children.slice(from, last ? to + 1 : to)) {
      const [begin, stop] = [child === first ? start : undefined, child === last ? end : undefined];
      if (!begin && !stop) {
        if (!remove) into?.appendChild(child.cloneNode(true));
        else if (into) into.appendChild(child);
        else child.remove();
      } else if (child instanceof DomText) this.#cut(into, child, remove, begin, stop);
      else {
        const copy = into && child.cloneNode(false);
        if (copy) into.appendChild(copy);
        this.#take(copy, child, remove, begin, stop);
      }
    }
  }
  #cut(into: DomNode | undefined, text: DomText, remove: boolean, start?: Point, end?: Point) {
    const { data } = text;
    const [from, to] = [start?.offset ?? 0, end?.offset ?? data.length];
    if (into) {
      const copy = text.cloneNode(false) as DomText;
      copy.data = data.slice(from, to);
      into.appendChild(copy);
    }
    if (remove) text.data = data.slice(0, from) + data.slice(to);
  }
  #contents(into: DomNode | undefined, remove: boolean): void {
    if (this.collapsed) return;
    const [start, end] = [this.#start, this.#end];
    const root = this.commonAncestorContainer;
    let left = start;
    if (!start.node.contains(end.node)) {
      let top = start.node;
      while (!top.parentNode!.contains(end.node)) top = top.parentNode!;
      left = { node: top.parentNode!, offset: indexOf(top) + 1 };
    }
    if (root instanceof DomText) this.#cut(into, root, remove, start, end);
    else this.#take(into, root, remove, start, end);
    if (!remove) return;
    this.#start = this.#end = left;
    this.changed?.();
  }
  cloneContents(): DomFragment {
    const fragment = this.document.createDocumentFragment();
    this.#contents(fragment, false);
    return fragment;
  }
  extractContents(): DomFragment {
    const fragment = this.document.createDocumentFragment();
    this.#contents(fragment, true);
    return fragment;
  }
  deleteContents(): void {
    this.#contents(undefined, true);
  }
  insertNode(node: DomNode): void {
    const { collapsed } = this;
    const { node: at, offset } = this.#start;
    const count = node instanceof DomFragment ? node.childNodes.length : 1;
    let [parent, anchor]: [DomNode, DomNode | null] = [at, at.childNodes[offset] ?? null];
    if (at instanceof DomText) {
      if (!at.parentNode)
        throw new DOMException("The text has no parent.", "HierarchyRequestError");
      parent = at.parentNode;
      const { end } = { end: this.#end };
      anchor = at.splitText(offset);
      if (end.node === at) this.#end = { node: anchor, offset: end.offset - offset };
    }
    parent.insertBefore(node, anchor);
    if (collapsed)
      this.#end = { node: parent, offset: anchor ? indexOf(anchor) : parent.childNodes.length };
    else if (this.#end.node === parent && !(at instanceof DomText)) this.#end = { node: parent, offset: this.#end.offset + count };
    this.changed?.();
  }
  surroundContents(element: DomElement): void {
    const partly = (point: Point) => {
      const node = point.node instanceof DomText ? point.node.parentNode : point.node;
      return node !== this.commonAncestorContainer && !(this.commonAncestorContainer instanceof DomText);
    };
    if (partly(this.#start) || partly(this.#end))
      throw new DOMException("The range has a part of an element.", "InvalidStateError");
    const content = this.extractContents();
    element.replaceChildren();
    this.insertNode(element);
    element.appendChild(content);
    this.selectNode(element);
  }
  createContextualFragment(html: string): DomFragment {
    const holder = this.document.createElement("template") as DomElement & { content?: DomFragment };
    holder.innerHTML = html;
    const fragment = this.document.createDocumentFragment();
    fragment.append(...(holder.content ?? holder).childNodes);
    return fragment;
  }

  getClientRects(): DOMRect[] {
    const rects: DOMRect[] = [];
    const [start, end] = [this.#start, this.#end];
    const visit = (node: DomNode, isInWhole = false) => {
      if (!this.intersectsNode(node) && node !== start.node && node !== end.node) return;
      if (node instanceof DomText) {
        const from = node === start.node ? start.offset : 0;
        rects.push(...this.document.textRects(node, from, node === end.node ? end.offset : node.length));
        return;
      }
      const parent = node.parentNode;
      const whole =
        parent &&
        compare({ node: parent, offset: indexOf(node) }, start) >= 0 &&
        compare({ node: parent, offset: indexOf(node) + 1 }, end) <= 0;
      // The boxes of an element stand for those of the elements in it.
      if (whole && !isInWhole) rects.push(...((node as DomElement).getClientRects() as DOMRect[]));
      for (const child of node.childNodes) visit(child, !!whole);
    };
    visit(this.commonAncestorContainer);
    return rects;
  }
  getBoundingClientRect(): DOMRect {
    const rects = this.getClientRects();
    const solid = rects.filter((rect) => rect.width || rect.height);
    if (!solid.length) return rects[0] ?? new DOMRect();
    const left = Math.min(...solid.map((rect) => rect.left));
    const top = Math.min(...solid.map((rect) => rect.top));
    const right = Math.max(...solid.map((rect) => rect.right));
    const bottom = Math.max(...solid.map((rect) => rect.bottom));
    return new DOMRect(left, top, right - left, bottom - top);
  }
}

export class Selection {
  #range?: Range;
  #backward = false;
  /** What Blitz selects, as this last saw it. A player can change it. */
  #seen = "";
  constructor(readonly document: DomDocument) {}

  /** Take over what the player selected. */
  #read(): Range | undefined {
    const points = this.document.selected();
    const key = points.map((point) => `${point.node.handle}:${point.offset}`).join();
    if (key === this.#seen) return this.#range;
    this.#seen = key;
    const [anchor, focus] = points;
    if (!anchor || !focus) return this.#show(undefined);
    this.#backward = compare(anchor, focus) > 0;
    const range = new Range(this.document);
    const [start, end] = this.#backward ? [focus, anchor] : [anchor, focus];
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    return this.#show(range);
  }
  #show(range: Range | undefined): Range | undefined {
    if (this.#range) this.#range.changed = undefined;
    this.#range = range;
    if (range) range.changed = () => this.#write();
    return range;
  }
  /** Let Blitz paint and copy the range. */
  #write(): void {
    const texts = this.#range && !this.#range.collapsed ? [...this.#range.texts()] : [];
    const parts = texts.filter(([, start, end]) => end > start);
    const [first, last] = [parts[0], parts.at(-1)];
    const points: Point[] =
      first && last
        ? [
            { node: first[0], offset: first[1] },
            { node: last[0], offset: last[2] },
          ]
        : [];
    if (this.#backward) points.reverse();
    this.document.select(points);
    this.#seen = this.document
      .selected()
      .map((point) => `${point.node.handle}:${point.offset}`)
      .join();
  }
  #set(range: Range | undefined, backward = false): void {
    this.#read();
    this.#backward = backward;
    this.#show(range);
    this.#write();
  }
  #end(anchor: boolean): Point | undefined {
    const range = this.#read();
    if (!range) return;
    return anchor !== this.#backward
      ? { node: range.startContainer, offset: range.startOffset }
      : { node: range.endContainer, offset: range.endOffset };
  }
  get anchorNode() {
    return this.#end(true)?.node ?? null;
  }
  get anchorOffset() {
    return this.#end(true)?.offset ?? 0;
  }
  get focusNode() {
    return this.#end(false)?.node ?? null;
  }
  get focusOffset() {
    return this.#end(false)?.offset ?? 0;
  }
  get isCollapsed() {
    return this.#read()?.collapsed ?? true;
  }
  get rangeCount() {
    return this.#read() ? 1 : 0;
  }
  get type() {
    const range = this.#read();
    return range ? (range.collapsed ? "Caret" : "Range") : "None";
  }
  get direction() {
    return this.isCollapsed ? "none" : this.#backward ? "backward" : "forward";
  }
  getRangeAt(index: number): Range {
    const range = this.#read();
    if (!range || index !== 0)
      throw new DOMException(`${index} is not a valid index.`, "IndexSizeError");
    return range;
  }
  addRange(range: Range): void {
    if (!this.#read()) this.#set(range);
  }
  removeRange(range: Range): void {
    if (this.#read() !== range) throw new DOMException("Not the selected range.", "NotFoundError");
    this.#set(undefined);
  }
  removeAllRanges(): void {
    this.#set(undefined);
  }
  empty(): void {
    this.#set(undefined);
  }
  collapse(node: DomNode | null, offset = 0): void {
    if (!node) return this.#set(undefined);
    const range = new Range(this.document);
    range.setStart(node, offset);
    range.collapse(true);
    this.#set(range);
  }
  setPosition(node: DomNode | null, offset = 0): void {
    this.collapse(node, offset);
  }
  collapseToStart(): void {
    this.#collapse(true);
  }
  collapseToEnd(): void {
    this.#collapse(false);
  }
  #collapse(start: boolean): void {
    const range = this.getRangeAt(0).cloneRange();
    range.collapse(start);
    this.#set(range);
  }
  setBaseAndExtent(anchor: DomNode, at: number, focus: DomNode, to: number): void {
    const backward = compare({ node: anchor, offset: at }, { node: focus, offset: to }) > 0;
    const range = new Range(this.document);
    range.setStart(...((backward ? [focus, to] : [anchor, at]) as [DomNode, number]));
    range.setEnd(...((backward ? [anchor, at] : [focus, to]) as [DomNode, number]));
    this.#set(range, backward);
  }
  extend(node: DomNode, offset = 0): void {
    const anchor = this.#end(true);
    if (!anchor) throw new DOMException("There is no selection.", "InvalidStateError");
    this.setBaseAndExtent(anchor.node, anchor.offset, node, offset);
  }
  selectAllChildren(node: DomNode): void {
    const range = new Range(this.document);
    range.selectNodeContents(node);
    this.#set(range);
  }
  deleteFromDocument(): void {
    this.#read()?.deleteContents();
  }
  containsNode(node: DomNode, partly = false): boolean {
    const range = this.#read();
    if (!range || !range.intersectsNode(node)) return false;
    if (partly || !node.parentNode) return true;
    const at = indexOf(node);
    return !range.comparePoint(node.parentNode, at) && !range.comparePoint(node.parentNode, at + 1);
  }
  toString(): string {
    return this.#read()?.toString() ?? "";
  }
}
