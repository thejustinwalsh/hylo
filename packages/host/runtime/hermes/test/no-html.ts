// The exports of blitz-dom/dom.ts without Blitz: a tree with attributes, text
// and events, and no styles, layout or paint. Every element is as large as the
// window. It lets the page runtime and a game start before the HTML layer runs
// on Hermes. Nothing here is for an app.
import type { UbEvent } from "ubrowser/core";

type Listener = ((event: UbEvent) => void) | { handleEvent(event: UbEvent): void };
const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());

export function decodeImage(bytes: Uint8Array): {
  width: number;
  height: number;
  data: Uint8Array;
} {
  const native = (globalThis as unknown as { hyloHermes?: { decodeImage(b: ArrayBuffer): any } })
    .hyloHermes;
  if (!native) return require("./no-html-bun.ts").decodeImage(bytes);
  const [width, height, data] = native.decodeImage(bytes.slice().buffer);
  return { width, height, data: new Uint8Array(data) };
}

export class DomNode {
  parentNode: DomNode | null = null;
  childNodes: DomNode[] = [];
  #listeners = new Map<string, Map<Listener, boolean>>();
  constructor(
    readonly ownerDocument: DomDocument,
    readonly handle: number,
  ) {}
  get parentElement() {
    return this.parentNode instanceof DomElement ? this.parentNode : null;
  }
  get children() {
    return this.childNodes.filter((node) => node instanceof DomElement);
  }
  get firstChild(): DomNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): DomNode | null {
    return this.childNodes.at(-1) ?? null;
  }
  get isConnected(): boolean {
    let node: DomNode = this;
    while (node.parentNode) node = node.parentNode;
    return node === this.ownerDocument.documentElement;
  }
  get textContent(): string {
    return this.childNodes.map((node) => node.textContent).join("");
  }
  set textContent(value: unknown) {
    for (const node of this.childNodes) node.parentNode = null;
    this.childNodes = [];
    if (value !== "" && value != null) this.append(String(value));
  }
  insertBefore<T extends DomNode>(child: T, anchor: DomNode | null): T {
    child.remove();
    const at = anchor ? this.childNodes.indexOf(anchor) : this.childNodes.length;
    this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    child.inserted();
    return child;
  }
  inserted(): void {}
  appendChild<T extends DomNode>(child: T): T {
    return this.insertBefore(child, null);
  }
  append(...nodes: (DomNode | string)[]): void {
    for (const node of nodes)
      this.appendChild(node instanceof DomNode ? node : this.ownerDocument.createTextNode(node));
  }
  replaceChildren(...nodes: (DomNode | string)[]): void {
    this.textContent = "";
    this.append(...nodes);
  }
  remove(): void {
    const siblings = this.parentNode?.childNodes;
    siblings?.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }
  removeChild<T extends DomNode>(child: T): T {
    child.remove();
    return child;
  }
  contains(node: DomNode | null): boolean {
    for (let at = node; at; at = at.parentNode) if (at === this) return true;
    return false;
  }
  cloneNode(_deep = false): DomNode {
    throw new Error("cloneNode needs the HTML layer");
  }
  addEventListener(type: string, listener: Listener, options?: { once?: boolean } | boolean) {
    if (!listener) return;
    let group = this.#listeners.get(type);
    if (!group) this.#listeners.set(type, (group = new Map()));
    group.set(listener, typeof options === "object" && options?.once === true);
  }
  removeEventListener(type: string, listener: Listener) {
    this.#listeners.get(type)?.delete(listener);
  }
  invoke(event: DomEvent): void {
    event.currentTarget = this;
    for (const [listener, once] of [...(this.#listeners.get(event.type) ?? [])]) {
      if (once) this.removeEventListener(event.type, listener);
      if (typeof listener === "function") listener.call(this, event);
      else listener.handleEvent(event);
    }
    const handler = (this as unknown as Record<string, unknown>)["on" + event.type];
    if (typeof handler === "function") handler.call(this, event);
  }
  dispatchEvent(event: DomEvent): boolean {
    let stopped = false;
    const set = (name: string, value: unknown) =>
      Object.defineProperty(event, name, { value, writable: true, configurable: true });
    set("target", this);
    set("currentTarget", this);
    set("defaultPrevented", event.defaultPrevented ?? false);
    set("stopPropagation", () => void (stopped = true));
    set("preventDefault", () => void (event.defaultPrevented = true));
    for (let node: DomNode | null = this; node && !stopped; node = node.parentNode)
      node.invoke(event);
    return !event.defaultPrevented;
  }
}
export interface DomEvent extends UbEvent {
  currentTarget?: unknown;
  defaultPrevented?: boolean;
}

export class DomText extends DomNode {
  data = "";
  override get textContent(): string {
    return this.data;
  }
  override set textContent(value: unknown) {
    this.data = String(value ?? "");
  }
}

export class DomElement extends DomNode {
  readonly nodeType = 1;
  readonly attributes = new Map<string, string>();
  #style?: Record<string, unknown>;
  get localName() {
    return this.ownerDocument.tags.get(this.handle)!;
  }
  get tagName() {
    return this.localName.toUpperCase();
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  setAttribute(name: string, value: unknown): void {
    this.attributes.set(name, String(value));
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  toggleAttribute(name: string, on = !this.hasAttribute(name)): boolean {
    if (on) this.setAttribute(name, "");
    else this.removeAttribute(name);
    return on;
  }
  get id() {
    return this.getAttribute("id") ?? "";
  }
  set id(value: string) {
    this.setAttribute("id", value);
  }
  get className() {
    return this.getAttribute("class") ?? "";
  }
  set className(value: string) {
    this.setAttribute("class", value);
  }
  get hidden() {
    return this.hasAttribute("hidden");
  }
  set hidden(on: boolean) {
    this.toggleAttribute("hidden", Boolean(on));
  }
  get classList() {
    const names = () => new Set(this.className.split(/\s+/).filter(Boolean));
    const change = (call: (set: Set<string>) => void) => {
      const set = names();
      call(set);
      this.className = [...set].join(" ");
    };
    const add = (...tokens: string[]) => change((set) => tokens.forEach((t) => set.add(t)));
    const remove = (...tokens: string[]) => change((set) => tokens.forEach((t) => set.delete(t)));
    return {
      add,
      remove,
      contains: (token: string) => names().has(token),
      toggle: (token: string, on = !names().has(token)) => ((on ? add : remove)(token), on),
    };
  }
  get dataset(): Record<string, string | undefined> {
    return new Proxy({} as Record<string, string | undefined>, {
      get: (_, key) => this.getAttribute("data-" + kebab(String(key))) ?? undefined,
      set: (_, key, value) => (this.setAttribute("data-" + kebab(String(key)), value), true),
    });
  }
  get style(): Record<string, unknown> {
    const values: Record<string, unknown> = {
      setProperty: (name: string, value: unknown) => void (values[name] = value),
      removeProperty: (name: string) => void delete values[name],
      getPropertyValue: (name: string) => values[name] ?? "",
    };
    return (this.#style ??= values);
  }
  set innerHTML(html: string) {
    this.textContent = "";
    this.ownerDocument.parse(html, this);
  }
  matches(selector: string): boolean {
    return selector.split(",").some((part) => {
      const test = part.trim();
      const match = /^([\w-]+)?((?:[#.][\w-]+|\[[\w-]+(?:="[^"]*")?\])*)$/.exec(test);
      if (!match) throw new Error(`The selector ${test} needs the HTML layer`);
      if (match[1] && match[1] !== this.localName) return false;
      for (const [, id, name, attribute, value] of match[2]!.matchAll(
        /#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g,
      )) {
        if (id && this.id !== id) return false;
        if (name && !this.classList.contains(name)) return false;
        if (attribute && !this.hasAttribute(attribute)) return false;
        if (value !== undefined && this.getAttribute(attribute!) !== value) return false;
      }
      return true;
    });
  }
  closest(selector: string): DomElement | null {
    for (let node: DomNode | null = this; node instanceof DomElement; node = node.parentNode)
      if (node.matches(selector)) return node;
    return null;
  }
  querySelectorAll(selector: string): DomElement[] {
    const found: DomElement[] = [];
    const visit = (node: DomNode) => {
      for (const child of node.childNodes) {
        if (child instanceof DomElement && child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  getBoundingClientRect() {
    const { width, height } = this.ownerDocument;
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height };
  }
  get clientWidth() {
    return Math.round(this.ownerDocument.width);
  }
  get clientHeight() {
    return Math.round(this.ownerDocument.height);
  }
  get offsetWidth() {
    return this.clientWidth;
  }
  get offsetHeight() {
    return this.clientHeight;
  }
  scrolls() {
    return false;
  }
  scrollBy() {}
  focus() {}
  blur() {}
  click() {
    this.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
  }
  get relList() {
    return { supports: (token: string) => token === "modulepreload" };
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() {
    return false;
  }
}

export function getComputedStyle(element: DomElement): Record<string, unknown> {
  return element.style;
}

const empty = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;

export class DomDocument {
  readonly observers = new Set();
  readonly resizeObservers = new Set();
  readonly tags = new Map<number, string>();
  readonly documentElement: DomElement;
  inlineImages = false;
  readonly visibilityState = "visible";
  readonly hidden = false;
  readonly readyState = "complete";
  readonly fonts = {
    status: "loaded",
    ready: Promise.resolve(),
    check: () => true,
    load: async () => [],
  };
  width = 0;
  height = 0;
  #next = 1;
  #canvas?: DomElement;
  constructor(
    html: string,
    viewport: { pixelWidth: number; pixelHeight: number; scale: number },
    readonly create = (owner: DomDocument, handle: number, _tag: string) =>
      new DomElement(owner, handle),
    readonly baseUrl = "",
  ) {
    this.resize(viewport.pixelWidth, viewport.pixelHeight, viewport.scale);
    const top = this.createElement("div");
    this.parse(html, top);
    this.documentElement = top.querySelector("html") ?? this.createElement("html");
    this.documentElement.remove();
    for (const tag of ["head", "body"])
      if (!this.documentElement.querySelector(tag))
        this.documentElement.append(this.createElement(tag));
  }
  get head() {
    return this.querySelector("head")!;
  }
  get body() {
    return this.querySelector("body")!;
  }
  get baseURI() {
    return this.baseUrl;
  }
  createElement = (tag: string): DomElement => {
    this.tags.set(++this.#next, tag.toLowerCase());
    return this.create(this, this.#next, tag.toLowerCase());
  };
  createElementNS = (_: string | null, tag: string): DomElement => this.createElement(tag);
  createTextNode = (data: string): DomText => {
    const node = new DomText(this, ++this.#next);
    node.data = String(data);
    return node;
  };
  /** Enough of HTML for a page's own markup: tags, attributes and text. */
  parse(html: string, into: DomNode): void {
    let at = into;
    const text = html.replace(/<!--[^]*?-->|<!doctype[^>]*>/gi, "");
    const token = /<(style|script)\b[^>]*>[^]*?<\/\1>|<(\/?)([a-z][\w-]*)([^>]*?)\/?>|[^<]+/gi;
    for (const [all, raw, closing, name, attributes] of text.matchAll(token)) {
      if (raw) continue;
      if (!name) at.append(all);
      else if (closing) {
        for (let node: DomNode | null = at; node && node !== into; node = node.parentNode)
          if ((node as DomElement).localName === name.toLowerCase()) {
            at = node.parentNode!;
            break;
          }
      } else {
        const element = this.createElement(name);
        for (const [, key, value] of attributes!.matchAll(/([\w:-]+)(?:\s*=\s*"([^"]*)")?/g))
          element.setAttribute(key!, value ?? "");
        at.appendChild(element);
        if (!empty.test(name.toLowerCase())) at = element;
      }
    }
  }
  querySelectorAll = (selector: string): DomElement[] => [
    ...(this.documentElement.matches(selector) ? [this.documentElement] : []),
    ...this.documentElement.querySelectorAll(selector),
  ];
  querySelector = (selector: string) => this.querySelectorAll(selector)[0] ?? null;
  getElementById = (id: string) => this.querySelector(`[id="${id}"]`);
  getElementsByTagName = (tag: string) => this.querySelectorAll(tag);
  /** Without a layout, every pointer event is the canvas's. */
  pointerTarget(): DomElement | null {
    return this.#canvas ?? null;
  }
  elementFromPoint = () => this.pointerTarget();
  cutout(element: DomElement) {
    this.#canvas = element;
  }
  resize(pixelWidth: number, pixelHeight: number, scale: number) {
    this.width = pixelWidth / scale;
    this.height = pixelHeight / scale;
  }
  paint(_time: number): number {
    return 0;
  }
  layer(): { changed: boolean; backdrop?: never } {
    return { changed: false };
  }
  close() {}
}
