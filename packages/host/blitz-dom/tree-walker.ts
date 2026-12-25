// `document.createTreeWalker` and `createNodeIterator`.
import type { DomNode } from "./dom.ts";

type Filter =
  | ((node: DomNode) => number)
  | { acceptNode(node: DomNode): number }
  | null
  | undefined;
export const NodeFilter = {
  FILTER_ACCEPT: 1,
  FILTER_REJECT: 2,
  FILTER_SKIP: 3,
  SHOW_ALL: 0xffffffff,
  SHOW_ELEMENT: 1,
  SHOW_TEXT: 4,
  SHOW_COMMENT: 128,
  SHOW_DOCUMENT: 256,
  SHOW_DOCUMENT_FRAGMENT: 1024,
};
const { FILTER_ACCEPT, FILTER_REJECT, FILTER_SKIP } = NodeFilter;

export class TreeWalker {
  currentNode: DomNode;
  constructor(
    readonly root: DomNode,
    readonly whatToShow = NodeFilter.SHOW_ALL,
    readonly filter: Filter = null,
  ) {
    this.currentNode = root;
  }
  #test(node: DomNode): number {
    const kind = (node as unknown as { nodeType: number }).nodeType;
    if (!((this.whatToShow >>> (kind - 1)) & 1)) return FILTER_SKIP;
    if (!this.filter) return FILTER_ACCEPT;
    return typeof this.filter === "function" ? this.filter(node) : this.filter.acceptNode(node);
  }
  accepts(node: DomNode): boolean {
    return this.#test(node) === FILTER_ACCEPT;
  }
  #go(node: DomNode): DomNode {
    return (this.currentNode = node);
  }
  parentNode(): DomNode | null {
    let node: DomNode | null = this.currentNode;
    while (node && node !== this.root) {
      node = node.parentNode;
      if (node && this.#test(node) === FILTER_ACCEPT) return this.#go(node);
    }
    return null;
  }
  #child(first: boolean): DomNode | null {
    const step = (node: DomNode) => (first ? node.nextSibling : node.previousSibling);
    const into = (node: DomNode) => (first ? node.firstChild : node.lastChild);
    let node = into(this.currentNode);
    while (node) {
      const result = this.#test(node);
      if (result === FILTER_ACCEPT) return this.#go(node);
      const inner: DomNode | null = result === FILTER_SKIP ? into(node) : null;
      if (inner) {
        node = inner;
        continue;
      }
      while (node) {
        const beside: DomNode | null = step(node);
        if (beside) {
          node = beside;
          break;
        }
        const parent: DomNode | null = node.parentNode;
        if (!parent || parent === this.root || parent === this.currentNode) return null;
        node = parent;
      }
    }
    return null;
  }
  firstChild(): DomNode | null {
    return this.#child(true);
  }
  lastChild(): DomNode | null {
    return this.#child(false);
  }
  #sibling(next: boolean): DomNode | null {
    let node: DomNode | null = this.currentNode;
    if (node === this.root) return null;
    while (node) {
      let beside: DomNode | null = next ? node.nextSibling : node.previousSibling;
      while (beside) {
        node = beside;
        const result = this.#test(node);
        if (result === FILTER_ACCEPT) return this.#go(node);
        beside = next ? node.firstChild : node.lastChild;
        if (result === FILTER_REJECT || !beside)
          beside = next ? node.nextSibling : node.previousSibling;
      }
      node = node!.parentNode;
      if (!node || node === this.root || this.#test(node) === FILTER_ACCEPT) return null;
    }
    return null;
  }
  nextSibling(): DomNode | null {
    return this.#sibling(true);
  }
  previousSibling(): DomNode | null {
    return this.#sibling(false);
  }
  nextNode(): DomNode | null {
    let node: DomNode = this.currentNode;
    let result = FILTER_ACCEPT;
    for (;;) {
      let next: DomNode | null = result === FILTER_REJECT ? null : node.firstChild;
      for (let at: DomNode | null = node; !next && at && at !== this.root; at = at.parentNode)
        next = at.nextSibling;
      if (!next) return null;
      node = next;
      result = this.#test(node);
      if (result === FILTER_ACCEPT) return this.#go(node);
    }
  }
  previousNode(): DomNode | null {
    let node: DomNode | null = this.currentNode;
    while (node && node !== this.root) {
      let beside: DomNode | null = node.previousSibling;
      while (beside) {
        node = beside;
        let result = this.#test(node);
        while (result !== FILTER_REJECT && node.lastChild) {
          node = node.lastChild;
          result = this.#test(node);
        }
        if (result === FILTER_ACCEPT) return this.#go(node);
        beside = node.previousSibling;
      }
      node = node.parentNode;
      if (node && this.#test(node) === FILTER_ACCEPT) return this.#go(node);
    }
    return null;
  }
}

/** Walks in the order of the page, and starts with the root itself. */
export class NodeIterator {
  readonly #walker: TreeWalker;
  #before = true;
  constructor(
    readonly root: DomNode,
    readonly whatToShow = NodeFilter.SHOW_ALL,
    readonly filter: Filter = null,
  ) {
    // An iterator goes into rejected nodes as well.
    const accept = (node: DomNode) => {
      const result = !filter
        ? FILTER_ACCEPT
        : typeof filter === "function"
          ? filter(node)
          : filter.acceptNode(node);
      return result === FILTER_REJECT ? FILTER_SKIP : result;
    };
    this.#walker = new TreeWalker(root, whatToShow, accept);
  }
  get referenceNode() {
    return this.#walker.currentNode;
  }
  get pointerBeforeReferenceNode() {
    return this.#before;
  }
  nextNode(): DomNode | null {
    if (!this.#before) return this.#walker.nextNode();
    this.#before = false;
    return this.#shows(this.#walker.currentNode) ?? this.#walker.nextNode();
  }
  previousNode(): DomNode | null {
    if (this.#before) return this.#walker.previousNode();
    this.#before = true;
    return this.#shows(this.#walker.currentNode) ?? this.#walker.previousNode();
  }
  detach(): void {}
  /** The node, if the iterator returns such nodes. */
  #shows(node: DomNode): DomNode | null {
    return this.#walker.accepts(node) ? node : null;
  }
}
