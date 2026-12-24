// The DOM interfaces a game uses, backed by a Blitz document. Blitz owns the
// tree, styles and layout. These wrappers hold handles and event listeners.
import { CString, dlopen, ptr, toArrayBuffer, type Pointer } from "bun:ffi";
import { domLibrary } from "../webgpu/host-paths.ts";
import { asPointer } from "../webgpu/ffi-pointer.ts";
import { existsSync } from "node:fs";
import { sharedGpu } from "./shared-gpu.ts";
import type { MutationObserver, ResizeObserver } from "./observers.ts";
import type { UbEvent } from "ubrowser/core";

const { symbols: native } = dlopen(
  domLibrary,
  {
    dom_new: { args: ["ptr", "usize", "ptr", "usize", "u32", "u32", "f32"], returns: "ptr" },
    dom_free: { args: ["ptr"], returns: "void" },
    dom_release: { args: ["ptr", "u32"], returns: "void" },
    dom_resize: { args: ["ptr", "u32", "u32", "f32"], returns: "void" },
    dom_create_element: { args: ["ptr", "ptr", "usize"], returns: "u32" },
    dom_create_text: { args: ["ptr", "ptr", "usize"], returns: "u32" },
    dom_insert: { args: ["ptr", "u32", "u32", "u32"], returns: "void" },
    dom_remove: { args: ["ptr", "u32"], returns: "void" },
    dom_set_attribute: { args: ["ptr", "u32", "ptr", "usize", "ptr", "usize"], returns: "void" },
    dom_remove_attribute: { args: ["ptr", "u32", "ptr", "usize"], returns: "void" },
    dom_get_attribute: { args: ["ptr", "u32", "ptr", "usize", "ptr"], returns: "ptr" },
    dom_tag: { args: ["ptr", "u32", "ptr"], returns: "ptr" },
    dom_set_text: { args: ["ptr", "u32", "ptr", "usize"], returns: "void" },
    dom_get_text: { args: ["ptr", "u32", "ptr"], returns: "ptr" },
    dom_set_inner_html: { args: ["ptr", "u32", "ptr", "usize"], returns: "void" },
    dom_parent: { args: ["ptr", "u32"], returns: "u32" },
    dom_children: { args: ["ptr", "u32", "ptr", "usize"], returns: "usize" },
    dom_query: { args: ["ptr", "u32", "ptr", "usize", "ptr", "usize"], returns: "usize" },
    dom_computed: { args: ["ptr", "u32", "ptr", "usize", "ptr"], returns: "ptr" },
    dom_matches: { args: ["ptr", "u32", "ptr", "usize"], returns: "i32" },
    dom_clone: { args: ["ptr", "u32", "bool"], returns: "u32" },
    dom_attribute_names: { args: ["ptr", "u32", "ptr"], returns: "ptr" },
    dom_scroll: { args: ["ptr", "u32", "ptr"], returns: "void" },
    dom_scroll_to: { args: ["ptr", "u32", "f64", "f64"], returns: "void" },
    dom_hit: { args: ["ptr", "f32", "f32"], returns: "u32" },
    dom_visible: { args: ["ptr", "u32", "u32"], returns: "bool" },
    dom_rect: { args: ["ptr", "u32", "ptr"], returns: "void" },
    dom_pointer: { args: ["ptr", "f32", "f32", "bool"], returns: "u32" },
    dom_focus: { args: ["ptr", "u32"], returns: "void" },
    dom_cutout: { args: ["ptr", "u32"], returns: "void" },
    image_decode: { args: ["ptr", "usize", "ptr"], returns: "ptr" },
    image_free: { args: ["ptr", "usize"], returns: "void" },
    dom_paint: { args: ["ptr", "f64"], returns: "u32" },
    dom_layer: { args: ["ptr", "u32", "ptr", "ptr", "usize"], returns: "bool" },
  },
);

const encoder = new TextEncoder();
const empty = new Uint8Array(1);
function text(value: unknown): [Uint8Array, number] {
  const bytes = encoder.encode(String(value));
  return bytes.length ? [bytes, bytes.length] : [empty, 0];
}
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

/** How to filter the picture behind a layer. The lengths are in device pixels. */
export interface Backdrop {
  area: { left: number; top: number; right: number; bottom: number };
  /** Standard deviation. */
  blur: number;
  opacity: number;
  /** Four rows of five, for straight-alpha RGBA and a constant. */
  color: number[];
  /** The border box in the element's coordinates: left, top, right and bottom. */
  shape: number[];
  /** Corner radii, from the top left clockwise. */
  radii: number[];
  /** An affine matrix from device pixels to the element's coordinates. */
  inverse: number[];
}

/** Decode PNG, JPEG or WebP to straight-alpha RGBA. */
export function decodeImage(bytes: Uint8Array) {
  const size = new Uint32Array(2);
  const pixels = bytes.length ? asPointer(native.image_decode(bytes, bytes.length, size)) : null;
  if (!pixels) throw new Error("The image could not be decoded");
  const [width, height] = size as unknown as [number, number];
  const length = width * height * 4;
  const data = new Uint8Array(toArrayBuffer(pixels, 0, length).slice(0));
  native.image_free(pixels, length);
  return { width, height, data };
}

type Listener = ((event: UbEvent) => void) | { handleEvent(event: UbEvent): void };
export interface DomEvent extends UbEvent {
  currentTarget?: unknown;
  defaultPrevented?: boolean;
}

export class DomNode {
  constructor(
    readonly ownerDocument: DomDocument,
    readonly handle: number,
  ) {}
  #listeners = new Map<string, Map<Listener, boolean>>();

  get isConnected(): boolean {
    let node: DomNode | null = this;
    while (node?.parentNode) node = node.parentNode;
    return node === this.ownerDocument.root;
  }
  get parentNode(): DomNode | null {
    return this.ownerDocument.wrap(native.dom_parent(this.ownerDocument.pointer, this.handle));
  }
  get parentElement(): DomNode | null {
    const parent = this.parentNode;
    return parent instanceof DomElement ? parent : null;
  }
  get childNodes(): DomNode[] {
    return this.ownerDocument.handles((out, capacity) =>
      native.dom_children(this.ownerDocument.pointer, this.handle, out, capacity),
    );
  }
  get children(): DomNode[] {
    return this.childNodes.filter((node) => node instanceof DomElement);
  }
  get firstChild(): DomNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): DomNode | null {
    return this.childNodes.at(-1) ?? null;
  }
  get firstElementChild(): DomNode | null {
    return this.children[0] ?? null;
  }
  get lastElementChild(): DomNode | null {
    return this.children.at(-1) ?? null;
  }
  get childElementCount(): number {
    return this.children.length;
  }
  hasChildNodes(): boolean {
    return this.firstChild !== null;
  }
  #sibling(step: number, elements: boolean): DomNode | null {
    const parent = this.parentNode;
    if (!parent) return null;
    const siblings = parent.childNodes;
    let at = siblings.indexOf(this) + step;
    while (elements && siblings[at] && !(siblings[at] instanceof DomElement)) at += step;
    return siblings[at] ?? null;
  }
  get nextSibling() {
    return this.#sibling(1, false);
  }
  get previousSibling() {
    return this.#sibling(-1, false);
  }
  get nextElementSibling() {
    return this.#sibling(1, true);
  }
  get previousElementSibling() {
    return this.#sibling(-1, true);
  }
  /** A copy without listeners, as in a browser. */
  cloneNode(deep = false): DomNode {
    return this.ownerDocument.wrap(
      native.dom_clone(this.ownerDocument.pointer, this.handle, Boolean(deep)),
    )!;
  }
  get textContent(): string {
    return this.ownerDocument.read((len) =>
      native.dom_get_text(this.ownerDocument.pointer, this.handle, len),
    )!;
  }
  set textContent(value: unknown) {
    this.replaced(() =>
      native.dom_set_text(this.ownerDocument.pointer, this.handle, ...text(value ?? "")),
    );
  }
  /** Replace this node's content, and tell the observers. */
  protected replaced(change: () => void): void {
    const { observers } = this.ownerDocument;
    if (!observers.size) return change();
    const isText = this instanceof DomText;
    const removedNodes = isText ? [] : this.childNodes;
    const oldValue = isText ? this.textContent : null;
    change();
    const addedNodes = isText ? [] : this.childNodes;
    if (!isText && !removedNodes.length && !addedNodes.length) return;
    const type = isText ? "characterData" : "childList";
    for (const observer of [...observers])
      observer.notice({ type, target: this, oldValue, addedNodes, removedNodes });
  }
  appendChild<T extends DomNode>(child: T): T {
    return this.insertBefore(child, null);
  }
  insertBefore<T extends DomNode>(child: T, anchor: DomNode | null): T {
    if (child instanceof DomFragment) {
      for (const node of child.childNodes) this.insertBefore(node, anchor);
      return child;
    }
    const { observers } = this.ownerDocument;
    if (observers.size) child.detached();
    native.dom_insert(this.ownerDocument.pointer, this.handle, child.handle, anchor?.handle ?? 0);
    for (const observer of [...observers])
      observer.notice({ type: "childList", target: this, addedNodes: [child] });
    child.inserted();
    return child;
  }
  /** Runs after the node gets a parent. */
  inserted(): void {}
  #insert(nodes: (DomNode | string)[], anchor: DomNode | null): void {
    for (const node of nodes)
      this.insertBefore(
        node instanceof DomNode ? node : this.ownerDocument.createTextNode(String(node)),
        anchor,
      );
  }
  append(...nodes: (DomNode | string)[]): void {
    this.#insert(nodes, null);
  }
  prepend(...nodes: (DomNode | string)[]): void {
    this.#insert(nodes, this.firstChild);
  }
  before(...nodes: (DomNode | string)[]): void {
    const parent = this.parentNode;
    if (parent) parent.#insert(nodes, this);
  }
  after(...nodes: (DomNode | string)[]): void {
    const parent = this.parentNode;
    if (parent) parent.#insert(nodes, this.nextSibling);
  }
  replaceWith(...nodes: (DomNode | string)[]): void {
    this.before(...nodes);
    this.remove();
  }
  replaceChild<T extends DomNode>(node: DomNode, child: T): T {
    child.replaceWith(node);
    return child;
  }
  replaceChildren(...nodes: (DomNode | string)[]): void {
    this.textContent = "";
    this.append(...nodes);
  }
  insertAdjacentElement(position: string, element: DomElement): DomElement | null {
    const inside = position === "afterbegin" || position === "beforeend";
    const parent = inside ? this : this.parentNode;
    if (!parent) return null;
    const siblings = parent.childNodes;
    const at =
      position === "afterbegin"
        ? 0
        : position === "beforeend"
          ? siblings.length
          : siblings.indexOf(this) + (position === "afterend" ? 1 : 0);
    return parent.insertBefore(element, siblings[at] ?? null);
  }
  removeChild<T extends DomNode>(child: T): T {
    child.remove();
    return child;
  }
  /** Tell the observers that this node leaves its parent. */
  detached(): void {
    const parent = this.parentNode;
    if (!parent) return;
    for (const observer of [...this.ownerDocument.observers])
      observer.notice({ type: "childList", target: parent, removedNodes: [this] });
  }
  remove(): void {
    if (this.ownerDocument.observers.size) this.detached();
    native.dom_remove(this.ownerDocument.pointer, this.handle);
  }
  contains(node: DomNode | null): boolean {
    for (let at = node; at; at = at.parentNode) if (at === this) return true;
    return false;
  }

  addEventListener(type: string, listener: Listener, options?: { once?: boolean } | boolean) {
    if (!listener) return;
    let group = this.#listeners.get(type);
    if (!group) this.#listeners.set(type, (group = new Map()));
    group.set(listener, typeof options === "object" && options?.once === true);
    // Blitz keeps the element alive, so its listeners must stay alive too.
    this.ownerDocument.pinned.add(this);
  }
  removeEventListener(type: string, listener: Listener) {
    const group = this.#listeners.get(type);
    if (group?.delete(listener) && !group.size) this.#listeners.delete(type);
    if (!this.#listeners.size) this.ownerDocument.pinned.delete(this);
  }
  /** Run this node's own listeners. */
  invoke(event: DomEvent): void {
    event.currentTarget = this;
    for (const [listener, once] of [...(this.#listeners.get(event.type) ?? [])]) {
      if (once) this.removeEventListener(event.type, listener);
      if (typeof listener === "function") listener.call(this, event);
      else listener.handleEvent(event);
    }
    const handler = (this as Record<string, unknown>)["on" + event.type];
    if (typeof handler === "function") handler.call(this, event);
  }
  /** Bubble from this node to the root element. */
  dispatchEvent(event: DomEvent): boolean {
    let stopped = false;
    // A standard Event has these as read-only accessors.
    const set = (name: keyof DomEvent, value: unknown) =>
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

export class DomText extends DomNode {
  get data() {
    return this.textContent;
  }
  set data(value: string) {
    this.textContent = value;
  }
}

/** Holds nodes until an insertion moves them into the page. */
export class DomFragment extends DomNode {
  readonly nodeType = 11;
  querySelector(selector: string) {
    return this.ownerDocument.query(selector, this.handle)[0] ?? null;
  }
  querySelectorAll(selector: string) {
    return this.ownerDocument.query(selector, this.handle);
  }
}

const voidElements =
  /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function serialize(node: DomNode): string {
  if (!(node instanceof DomElement))
    return /^(style|script)$/.test((node.parentElement as DomElement | null)?.localName ?? "")
      ? node.textContent
      : escapeHtml(node.textContent);
  const tag = node.localName;
  const attributes = node
    .getAttributeNames()
    .map((name) => ` ${name}="${escapeHtml(node.getAttribute(name)!).replace(/"/g, "&quot;")}"`);
  const open = `<${tag}${attributes.join("")}>`;
  return voidElements.test(tag) ? open : `${open}${node.innerHTML}</${tag}>`;
}

export class DomElement extends DomNode {
  readonly nodeType = 1;
  #style = new Map<string, string>();
  #styleProxy?: Record<string, unknown>;
  #tag?: string;

  get localName(): string {
    return (this.#tag ??= this.ownerDocument.read((len) =>
      native.dom_tag(this.ownerDocument.pointer, this.handle, len),
    )!);
  }
  get tagName() {
    return this.localName.toUpperCase();
  }
  get nodeName() {
    return this.tagName;
  }
  getAttributeNames(): string[] {
    const names = this.ownerDocument.read((len) =>
      native.dom_attribute_names(this.ownerDocument.pointer, this.handle, len),
    );
    return names ? names.split("\n") : [];
  }
  getAttribute(name: string): string | null {
    return this.ownerDocument.read((len) =>
      native.dom_get_attribute(this.ownerDocument.pointer, this.handle, ...text(name), len),
    );
  }
  hasAttribute(name: string) {
    return this.getAttribute(name) !== null;
  }
  setAttribute(name: string, value: unknown): void {
    const oldValue = this.getAttribute(name);
    const { pointer } = this.ownerDocument;
    if (oldValue !== String(value))
      native.dom_set_attribute(pointer, this.handle, ...text(name), ...text(value));
    // A browser reports this even when the value stays the same.
    this.#noticed(name, oldValue);
  }
  removeAttribute(name: string): void {
    const oldValue = this.getAttribute(name);
    if (oldValue === null) return;
    native.dom_remove_attribute(this.ownerDocument.pointer, this.handle, ...text(name));
    this.#noticed(name, oldValue);
  }
  #noticed(attributeName: string, oldValue: string | null) {
    for (const observer of [...this.ownerDocument.observers])
      observer.notice({ type: "attributes", target: this, attributeName, oldValue });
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
  // Links and stylesheets.
  get rel() {
    return this.getAttribute("rel") ?? "";
  }
  set rel(value: string) {
    this.setAttribute("rel", value);
  }
  get href() {
    return this.getAttribute("href") ?? "";
  }
  set href(value: string) {
    this.setAttribute("href", value);
  }
  get classList() {
    const names = () => new Set(this.className.split(/\s+/).filter((name) => name));
    const write = (set: Set<string>) => (this.className = [...set].join(" "));
    const add = (...tokens: string[]) => {
      const set = names();
      for (const token of tokens) set.add(token);
      write(set);
    };
    const remove = (...tokens: string[]) => {
      const set = names();
      for (const token of tokens) set.delete(token);
      write(set);
    };
    return {
      add,
      remove,
      contains: (token: string) => names().has(token),
      toggle: (token: string, on = !names().has(token)) => {
        if (on) add(token);
        else remove(token);
        return on;
      },
    };
  }
  get hidden() {
    return this.hasAttribute("hidden");
  }
  set hidden(on: boolean) {
    this.toggleAttribute("hidden", Boolean(on));
  }
  get dataset(): Record<string, string | undefined> {
    return new Proxy({} as Record<string, string | undefined>, {
      get: (_, key) => this.getAttribute("data-" + kebab(String(key))) ?? undefined,
      has: (_, key) => this.hasAttribute("data-" + kebab(String(key))),
      set: (_, key, value) => (this.setAttribute("data-" + kebab(String(key)), value), true),
      deleteProperty: (_, key) => (this.removeAttribute("data-" + kebab(String(key))), true),
    });
  }
  get style(): Record<string, unknown> {
    if (this.#styleProxy) return this.#styleProxy;
    const styles = this.#style;
    const commit = () =>
      this.setAttribute("style", [...styles].map(([name, value]) => `${name}:${value}`).join(";"));
    const parse = (value: string) => {
      styles.clear();
      for (const rule of value.split(/;(?![^(]*\))/)) {
        const colon = rule.indexOf(":");
        if (colon > 0) styles.set(rule.slice(0, colon).trim(), rule.slice(colon + 1).trim());
      }
    };
    parse(this.getAttribute("style") ?? "");
    const set = (name: string, value: unknown) => {
      if (value === "" || value == null) styles.delete(name);
      else styles.set(name, String(value));
      commit();
    };
    const property = (key: string) => (key.startsWith("--") ? key : kebab(key));
    const methods: Record<string, unknown> = {
      setProperty: set,
      removeProperty: (name: string) => set(name, ""),
      getPropertyValue: (name: string) => styles.get(name) ?? "",
    };
    return (this.#styleProxy = new Proxy(methods, {
      get: (_, key) =>
        typeof key !== "string"
          ? undefined
          : key === "cssText"
            ? (this.getAttribute("style") ?? "")
            : (methods[key] ?? styles.get(property(key)) ?? ""),
      set: (_, key, value) => {
        if (key === "cssText") {
          parse(String(value));
          commit();
        } else set(property(String(key)), value);
        return true;
      },
    }));
  }
  get innerHTML(): string {
    return this.childNodes.map(serialize).join("");
  }
  get outerHTML(): string {
    return serialize(this);
  }
  /** The text, without the line breaks that the layout adds in a browser. */
  get innerText(): string {
    return this.textContent;
  }
  set innerText(value: string) {
    this.textContent = value;
  }
  insertAdjacentHTML(position: string, html: string): void {
    const holder = this.ownerDocument.createElement("div");
    holder.innerHTML = html;
    const nodes = holder.childNodes;
    if (position === "beforebegin") this.before(...nodes);
    else if (position === "afterbegin") this.prepend(...nodes);
    else if (position === "beforeend") this.append(...nodes);
    else if (position === "afterend") this.after(...nodes);
    else throw new SyntaxError(`The position ${position} is not valid`);
  }
  matches(selector: string): boolean {
    const result = native.dom_matches(
      this.ownerDocument.pointer,
      this.handle,
      ...text(selector),
    );
    if (result < 0) throw new SyntaxError(`${selector} is not a valid selector`);
    return result === 1;
  }
  closest(selector: string): DomElement | null {
    for (let node: DomNode | null = this; node instanceof DomElement; node = node.parentNode)
      if (node.matches(selector)) return node;
    return null;
  }
  set innerHTML(html: string) {
    this.replaced(() =>
      native.dom_set_inner_html(this.ownerDocument.pointer, this.handle, ...text(html)),
    );
  }

  querySelector(selector: string) {
    return this.ownerDocument.query(selector, this.handle)[0] ?? null;
  }
  querySelectorAll(selector: string) {
    return this.ownerDocument.query(selector, this.handle);
  }

  getBoundingClientRect() {
    const out = new Float64Array(4);
    native.dom_rect(this.ownerDocument.pointer, this.handle, out);
    const [x, y, width, height] = out as unknown as [number, number, number, number];
    return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height };
  }
  /** Whether the element has a box, and optionally whether CSS lets it show. */
  checkVisibility(
    options: {
      visibilityProperty?: boolean;
      checkVisibilityCSS?: boolean;
      opacityProperty?: boolean;
      checkOpacity?: boolean;
    } = {},
  ): boolean {
    const visibility = options.visibilityProperty || options.checkVisibilityCSS ? 1 : 0;
    const opacity = options.opacityProperty || options.checkOpacity ? 2 : 0;
    return native.dom_visible(this.ownerDocument.pointer, this.handle, visibility | opacity);
  }
  // Border widths are not subtracted from the client size.
  get clientWidth() {
    return Math.round(this.getBoundingClientRect().width);
  }
  get clientHeight() {
    return Math.round(this.getBoundingClientRect().height);
  }
  get offsetWidth() {
    return this.clientWidth;
  }
  get offsetHeight() {
    return this.clientHeight;
  }

  #scroll(): number[] {
    const out = new Float64Array(6);
    native.dom_scroll(this.ownerDocument.pointer, this.handle, out);
    return [...out];
  }
  get scrollLeft() {
    return this.#scroll()[0]!;
  }
  set scrollLeft(x: number) {
    this.scrollTo(x, this.scrollTop);
  }
  get scrollTop() {
    return this.#scroll()[1]!;
  }
  set scrollTop(y: number) {
    this.scrollTo(this.scrollLeft, y);
  }
  get scrollWidth() {
    return Math.round(this.#scroll()[2]!);
  }
  get scrollHeight() {
    return Math.round(this.#scroll()[3]!);
  }
  /** Scrolls at once, also with `behavior: "smooth"`. */
  scrollTo(x: number | { left?: number; top?: number } = {}, y?: number): void {
    const [left, top] = this.#scroll() as [number, number];
    const to = typeof x === "object" ? x : { left: x, top: y };
    const { pointer } = this.ownerDocument;
    native.dom_scroll_to(pointer, this.handle, Number(to.left ?? left), Number(to.top ?? top));
    const [newLeft, newTop] = this.#scroll();
    if (newLeft !== left || newTop !== top)
      this.invoke({ type: "scroll", target: this, preventDefault() {}, stopPropagation() {} });
  }
  scrollBy(x: number | { left?: number; top?: number } = {}, y?: number): void {
    const by = typeof x === "object" ? x : { left: x, top: y };
    this.scrollTo(this.scrollLeft + (by.left ?? 0), this.scrollTop + (by.top ?? 0));
  }
  scrollIntoView(options?: boolean | { block?: string; inline?: string }): void {
    const block =
      typeof options === "object" ? (options.block ?? "start") : options === false ? "end" : "start";
    const inline = (typeof options === "object" && options.inline) || "nearest";
    /** How far to scroll so that `start` to `end` is where it should be in `size`. */
    const distance = (align: string, start: number, end: number, size: number) => {
      if (align === "start") return start;
      if (align === "end") return end - size;
      if (align === "center") return (start + end - size) / 2;
      if (start >= 0 === end <= size) return 0;
      // The nearest edge.
      return Math.abs(start) < Math.abs(end - size) ? start : end - size;
    };
    for (let node = this.parentNode; node instanceof DomElement; node = node.parentNode) {
      if (!node.scrolls()) continue;
      const outer = node.getBoundingClientRect();
      const { left, right, top, bottom } = this.getBoundingClientRect();
      node.scrollBy(
        distance(inline, left - outer.left, right - outer.left, outer.width),
        distance(block, top - outer.top, bottom - outer.top, outer.height),
      );
    }
  }
  /** Whether the wheel can scroll this element. */
  scrolls(): boolean {
    const [, , width, height, clientWidth, clientHeight] = this.#scroll() as number[];
    const style = getComputedStyle(this);
    const can = (overflow: unknown) => overflow === "auto" || overflow === "scroll";
    return (
      (height! > clientHeight! + 1 && can(style.overflowY)) ||
      (width! > clientWidth! + 1 && can(style.overflowX))
    );
  }

  focus(_options?: unknown) {
    this.ownerDocument.activeElement = this;
    native.dom_focus(this.ownerDocument.pointer, this.handle);
  }
  blur() {
    if (this.ownerDocument.activeElement !== this) return;
    this.ownerDocument.activeElement = null;
    native.dom_focus(this.ownerDocument.pointer, 0);
  }
  click() {
    this.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() {
    return false;
  }
  /**
   * Blitz reads a linked stylesheet when the link enters the page, and tells no
   * one. Vite waits for the event before it runs a module that has styles.
   */
  override inserted() {
    if (this.localName !== "link" || this.rel.toLowerCase() !== "stylesheet" || !this.href) return;
    const url = new URL(this.href, this.ownerDocument.baseUrl || "file:///");
    const type = url.protocol !== "file:" || existsSync(url) ? "load" : "error";
    setImmediate(() =>
      this.invoke({ type, target: this, preventDefault() {}, stopPropagation() {} }),
    );
  }
  /** Vite's preload helper asks a link element for this before polyfilling. */
  get relList() {
    return { supports: (token: string) => token === "modulepreload" };
  }
}

/** The styles that apply to an element. They stay current, as in a browser. */
export function getComputedStyle(element: DomElement): Record<string, unknown> {
  const { ownerDocument, handle } = element;
  const value = (name: string) =>
    ownerDocument.read((len) =>
      native.dom_computed(ownerDocument.pointer, handle, ...text(name), len),
    ) ?? "";
  return new Proxy({} as Record<string, unknown>, {
    get: (_, key) =>
      typeof key !== "string"
        ? undefined
        : key === "getPropertyValue"
          ? value
          : value(key === "cssFloat" ? "float" : kebab(key)),
  });
}

export class DomDocument {
  readonly pointer: Pointer;
  readonly pinned = new Set<DomNode>();
  readonly observers = new Set<MutationObserver>();
  readonly resizeObservers = new Set<ResizeObserver>();
  readonly root: DomNode;
  activeElement: DomElement | null = null;
  #wrappers = new Map<number, WeakRef<DomNode>>();
  #length = new BigUint64Array(1);
  #released = new FinalizationRegistry<number>((handle) => {
    // A newer wrapper can already own this handle.
    if (this.#closed || this.#wrappers.get(handle)?.deref()) return;
    this.#wrappers.delete(handle);
    native.dom_release(this.pointer, handle);
  });
  /** Paint page images from the bytes that the page fetched, not from its folder. */
  inlineImages = false;
  readonly visibilityState = "visible";
  readonly hidden = false;
  readonly readyState = "complete";
  hasFocus = () => true;
  get title(): string {
    return this.querySelector("title")?.textContent ?? "";
  }
  set title(value: string) {
    let element = this.querySelector("title");
    if (!element) this.head.appendChild((element = this.createElement("title")));
    element.textContent = value;
  }
  /** The fonts of an app are files beside it, so a page never waits for one. */
  readonly fonts = {
    status: "loaded",
    ready: Promise.resolve(),
    check: () => true,
    load: async () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  /** Pages resolve their relative URLs against this. */
  get baseURI() {
    return this.baseUrl || location.href;
  }
  #closed = false;
  #create: (document: DomDocument, handle: number, tag: string) => DomElement;

  constructor(
    html: string,
    viewport: { pixelWidth: number; pixelHeight: number; scale: number },
    createElement = (document: DomDocument, handle: number, _tag: string) =>
      new DomElement(document, handle),
    /** The page's file URL. Images, fonts and linked styles load from its folder. */
    readonly baseUrl = "",
  ) {
    this.#create = createElement;
    const { pixelWidth, pixelHeight, scale } = viewport;
    const pointer = asPointer(
      native.dom_new(...text(html), ...text(baseUrl), pixelWidth, pixelHeight, scale),
    );
    if (!pointer) throw new Error("Blitz could not create the document");
    this.pointer = pointer;
    let top = this.documentElement as DomNode;
    while (top.parentNode) top = top.parentNode;
    this.root = top;
    this.pinned.add(top);
  }

  wrap(handle: number): DomNode | null {
    if (!handle) return null;
    const existing = this.#wrappers.get(handle)?.deref();
    if (existing) return existing;
    const tag = this.read((len) => native.dom_tag(this.pointer, handle, len));
    const node = tag ? this.#create(this, handle, tag) : new DomText(this, handle);
    this.#wrappers.set(handle, new WeakRef(node));
    this.#released.register(node, handle);
    return node;
  }
  read(call: (length: BigUint64Array) => Pointer | bigint | null): string | null {
    const pointer = asPointer(call(this.#length));
    const length = Number(this.#length[0]);
    if (!pointer) return null;
    return length ? new CString(pointer, 0, length).toString() : "";
  }
  handles(call: (out: Uint32Array, capacity: number) => number | bigint): DomNode[] {
    let out = new Uint32Array(32);
    let count = Number(call(out, out.length));
    if (count > out.length && count < 2 ** 32) {
      out = new Uint32Array(count);
      count = Number(call(out, out.length));
    }
    if (count >= 2 ** 32) throw new SyntaxError("Invalid selector");
    return [...out.subarray(0, count)].map((handle) => this.wrap(handle)!);
  }

  createElement = (tag: string): DomElement =>
    this.wrap(native.dom_create_element(this.pointer, ...text(tag.toLowerCase()))) as DomElement;
  createElementNS = (_: string | null, tag: string): DomElement => this.createElement(tag);
  createDocumentFragment = (): DomFragment => {
    const handle = native.dom_create_element(this.pointer, ...text("div"));
    const node = new DomFragment(this, handle);
    this.#wrappers.set(handle, new WeakRef(node));
    this.#released.register(node, handle);
    return node;
  };
  createTextNode = (data: string): DomText =>
    this.wrap(native.dom_create_text(this.pointer, ...text(data))) as DomText;
  query(selector: string, scope = 0): DomElement[] {
    return this.handles((out, capacity) =>
      native.dom_query(this.pointer, scope, ...text(selector), out, capacity),
    ) as DomElement[];
  }
  querySelector = (selector: string) => this.query(selector)[0] ?? null;
  querySelectorAll = (selector: string) => this.query(selector);
  getElementById = (id: string) => this.querySelector(`[id="${id.replace(/["\\]/g, "\\$&")}"]`);
  getElementsByTagName = (tag: string) => this.query(tag);
  get documentElement() {
    return this.querySelector("html")!;
  }
  get head() {
    return this.querySelector("head")!;
  }
  get body() {
    return this.querySelector("body")!;
  }

  elementFromPoint = (x: number, y: number): DomElement | null =>
    this.wrap(native.dom_hit(this.pointer, x, y)) as DomElement | null;

  /** Update hover and press state, then return the element under the pointer. */
  pointerTarget(x: number, y: number, pressed: boolean): DomElement | null {
    return this.wrap(native.dom_pointer(this.pointer, x, y, pressed)) as DomElement | null;
  }
  /** Present this canvas's pixels underneath the document. */
  cutout(element: DomElement) {
    native.dom_cutout(this.pointer, element.handle);
  }
  resize(pixelWidth: number, pixelHeight: number, scale: number) {
    native.dom_resize(this.pointer, pixelWidth, pixelHeight, scale);
  }
  /**
   * Paint the document. Returns its number of layers, or 0 when all of their
   * pixels are current. A layer starts at each element with a `backdrop-filter`.
   */
  paint(time: number): number {
    return native.dom_paint(this.pointer, time);
  }
  /**
   * Paint on this GPU device from now on, so that `layer` can write to its
   * textures. Returns false if the library cannot do that.
   */
  share(device: { readonly handle: Pointer }): boolean {
    const shared = sharedGpu();
    shared?.dom_share_device(this.pointer, device.handle);
    return !!shared;
  }
  /** Write a layer's premultiplied RGBA to `target`, if it changed. */
  layer(
    index: number,
    target: Uint8Array | { readonly handle: Pointer },
  ): { changed: boolean; backdrop?: Backdrop } {
    const values = new Float32Array(40);
    const changed =
      target instanceof Uint8Array
        ? native.dom_layer(this.pointer, index, values, ptr(target), target.length)
        : sharedGpu()!.dom_layer_texture(this.pointer, index, values, target.handle);
    const [left, top, right, bottom, blur, opacity, ...rest] = values as unknown as number[];
    if (blur! < 0) return { changed };
    const area = { left: left!, top: top!, right: right!, bottom: bottom! };
    const [color, shape, radii, inverse] = [
      rest.slice(0, 20),
      rest.slice(20, 24),
      rest.slice(24, 28),
      rest.slice(28),
    ] as const;
    const backdrop = { area, blur: blur!, opacity: opacity!, color, shape, radii, inverse };
    return { changed, backdrop };
  }
  close() {
    if (this.#closed) return;
    this.#closed = true;
    native.dom_free(this.pointer);
  }
}
