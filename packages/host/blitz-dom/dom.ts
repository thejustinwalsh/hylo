// The DOM interfaces a game uses, backed by a Blitz document. Blitz owns the
// tree, styles and layout. These wrappers hold handles and event listeners.
import {
  CString,
  JSCallback,
  openLibrary,
  ptr,
  toArrayBuffer,
  type Pointer,
} from "../runtime/bun.ts";
import type { IntersectionObserver } from "./intersection-observer.ts";
import { reflectAttributes } from "./reflect.ts";
import { type StyleAction, cssName, styleActions, styleDeclaration, StyleMemory } from "./style-declaration.ts";
import { AdoptedSheets } from "./adopted-sheets.ts";
import { type CssSheet, type SheetAction, sheetActions, sheetOf } from "./style-sheets.ts";
import { NodeIterator, TreeWalker } from "./tree-walker.ts";
import { type Point, Range, Selection } from "./selection.ts";
import { choiceOf, chosenOf, choose, markControls, resetChoice, OptionList, optionAfter, optionsOf, textOf } from "./select.ts";
import { Animations, KeyframeEffect, ScriptAnimation, type AnimateOptions, type Keyframes } from "./animate.ts";
import { Dialogs, supportDialog } from "./dialog.ts";
import { popoverKind } from "./popover.ts";
import { matchStates } from "../dom-composition/states.mjs";
import { meterOf, progressOf, sliderOf } from "./slider.ts";
import { DataTransfer, dropEffects, ElementDrag, fileList, type DropEffect } from "./data-transfer.ts";
import { MediaQueries } from "./media-queries.ts";
import { addressOf, resetParts, typesOf } from "./forms.ts";
import { domSymbols } from "./dom-symbols.ts";
import { domLibrary } from "../webgpu/host-paths.ts";
import { asPointer } from "../webgpu/ffi-pointer.ts";
import { existsSync } from "node:fs";
import { sharedGpu } from "./shared-gpu.ts";
import type { MutationObserver, ResizeObserver } from "./observers.ts";
import { eventClasses } from "./browser-state.ts";
import { FileCache } from "./file-cache.ts";
import { inApp, webPage } from "../workers/web-address.ts";
import type { UbEvent } from "ubrowser/core";

const native = openLibrary(domLibrary, domSymbols);

const encoder = new TextEncoder();
const empty = new Uint8Array(1);
function text(value: unknown): [Uint8Array, number] {
  const bytes = encoder.encode(String(value));
  return bytes.length ? [bytes, bytes.length] : [empty, 0];
}
const nowhere: [Uint32Array, number] = [new Uint32Array(1), 0];
const places = (path: number[]): [Uint32Array, number] =>
  path.length ? [Uint32Array.from(path), path.length] : nowhere;
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

/** Too small for any page. */
const noPixels = new Uint8Array(1);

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
  /** Missing in the events that μBrowser makes, which all bubble. */
  bubbles?: boolean;
  cancelBubble?: boolean;
}

/**
 * The wrappers of the nodes in one tree. Each of them keeps all others alive, and the
 * document keeps those of its own tree. So a node keeps its handlers and the fields that a
 * script gave it for as long as the script can reach it, as in browsers.
 */
class Kin {
  readonly nodes = new Set<DomNode>();
  constructor(readonly root: DomNode) {}
  take(node: DomNode): void {
    node.kin?.nodes.delete(node);
    node.kin = this;
    this.nodes.add(node);
  }
}

export class DomNode {
  /** @internal */
  kin!: Kin;
  constructor(
    readonly ownerDocument: DomDocument,
    readonly handle: number,
  ) {}
  #listeners = new Map<string, Map<Listener, boolean>>();

  get isConnected(): boolean {
    return this.kin.root === this.ownerDocument.root;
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
  #near(place: number, elements: boolean): DomNode | null {
    const { ownerDocument } = this;
    return ownerDocument.wrap(
      native.dom_near(ownerDocument.pointer, this.handle, place, elements),
    );
  }
  get firstChild(): DomNode | null {
    return this.#near(0, false);
  }
  get lastChild(): DomNode | null {
    return this.#near(1, false);
  }
  get firstElementChild(): DomNode | null {
    return this.#near(0, true);
  }
  get lastElementChild(): DomNode | null {
    return this.#near(1, true);
  }
  get childElementCount(): number {
    return this.children.length;
  }
  hasChildNodes(): boolean {
    return this.firstChild !== null;
  }
  get nextSibling() {
    return this.#near(2, false);
  }
  get previousSibling() {
    return this.#near(3, false);
  }
  get nextElementSibling() {
    return this.#near(2, true);
  }
  get previousElementSibling() {
    return this.#near(3, true);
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
    this.ownerDocument.leaves(this, false);
    const { ownerDocument } = this;
    const held = this instanceof DomText ? [] : ownerDocument.held(this);
    const inner = change;
    change = () => {
      inner();
      for (const node of held) ownerDocument.settle(node);
    };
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
    if (anchor && anchor.parentNode !== this)
      throw new DOMException("The node before which to insert is not a child of this node.", "NotFoundError");
    if (child === (this as DomNode) || (child.firstChild && child.contains(this)))
      throw new DOMException("The new child contains the parent.", "HierarchyRequestError");
    if (anchor === (child as DomNode)) anchor = child.nextSibling;
    const { observers } = this.ownerDocument;
    this.ownerDocument.leaves(child);
    if (observers.size) child.detached();
    native.dom_insert(this.ownerDocument.pointer, this.handle, child.handle, anchor?.handle ?? 0);
    if (!(child instanceof DomText)) this.ownerDocument.controlsInserted();
    this.ownerDocument.keepCutouts(child);
    this.ownerDocument.settle(child, true);
    for (const observer of [...observers])
      observer.notice({ type: "childList", target: this, addedNodes: [child] });
    child.inserted();
    return child;
  }
  /** Runs after the node gets a parent. */
  inserted(): void {}
  #insert(nodes: (DomNode | string)[], anchor: DomNode | null): void {
    // The place is before the first one that does not move itself.
    while (anchor && nodes.includes(anchor)) anchor = anchor.nextSibling;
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
    if (!nodes.includes(this)) this.remove();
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
    this.ownerDocument.leaves(this);
    native.dom_remove(this.ownerDocument.pointer, this.handle);
    this.ownerDocument.settle(this, true);
  }
  get nodeValue(): string | null {
    return null;
  }
  set nodeValue(_: string | null) {}
  getRootNode(): unknown {
    let node: DomNode = this;
    while (node.parentNode) node = node.parentNode;
    return node === this.ownerDocument.root ? this.ownerDocument : node;
  }
  get baseURI(): string {
    return this.ownerDocument.baseURI;
  }
  isEqualNode(node: DomNode | null): boolean {
    return !!node && (node === this || serialize(node) === serialize(this));
  }
  moveBefore(node: DomNode, anchor: DomNode | null): void {
    this.insertBefore(node, anchor);
  }
  isSameNode(node: DomNode | null): boolean {
    return node === this;
  }
  /** Join the texts that lie side by side, and drop the empty ones. */
  normalize(): void {
    let before: DomText | undefined;
    for (const node of this.childNodes) {
      if (!(node instanceof DomText) || node instanceof DomComment) {
        before = undefined;
        node.normalize();
      } else if (!node.data) node.remove();
      else if (before) {
        before.data += node.data;
        node.remove();
      } else before = node;
    }
  }
  compareDocumentPosition(other: DomNode): number {
    if (other === this) return 0;
    const path = (node: DomNode) => {
      const nodes = [node];
      while (nodes[0]!.parentNode) nodes.unshift(nodes[0]!.parentNode);
      return nodes;
    };
    const [a, b] = [path(this), path(other)];
    if (a[0] !== b[0]) return 1 | 32 | (this.handle < other.handle ? 4 : 2);
    let at = 0;
    while (a[at] && a[at] === b[at]) at++;
    if (!a[at]) return 16 | 4;
    if (!b[at]) return 8 | 2;
    const siblings = a[at - 1]!.childNodes;
    return siblings.indexOf(a[at]!) < siblings.indexOf(b[at]!) ? 4 : 2;
  }
  contains(node: DomNode | null): boolean {
    for (let at = node; at; at = at.parentNode) if (at === this) return true;
    return false;
  }

  addEventListener(
    type: string,
    listener: Listener,
    options?: { once?: boolean; signal?: AbortSignal } | boolean,
  ) {
    const signal = typeof options === "object" ? options?.signal : undefined;
    if (!listener || signal?.aborted) return;
    signal?.addEventListener("abort", () => this.removeEventListener(type, listener));
    let group = this.#listeners.get(type);
    if (!group) this.#listeners.set(type, (group = new Map()));
    group.set(listener, typeof options === "object" && options?.once === true);
  }
  removeEventListener(type: string, listener: Listener) {
    const group = this.#listeners.get(type);
    if (group?.delete(listener) && !group.size) this.#listeners.delete(type);
  }
  /** A non-bubbling event only reaches this node. Leave property getters to invoke(). */
  listens(type: string): boolean {
    return this.#listeners.has(type) || "on" + type in this;
  }
  /** Run this node's own listeners. */
  invoke(event: DomEvent, stopped = () => false): void {
    event.currentTarget = this;
    for (const [listener, once] of [...(this.#listeners.get(event.type) ?? [])]) {
      if (stopped()) return;
      if (once) this.removeEventListener(event.type, listener);
      this.ownerDocument.guard(() => {
        if (typeof listener === "function") listener.call(this, event);
        else listener.handleEvent(event);
      });
    }
    const handler = (this as Record<string, unknown>)["on" + event.type];
    if (typeof handler === "function") this.ownerDocument.guard(() => handler.call(this, event));
  }
  /** Bubble from this node to the window. A click also has its default action. */
  dispatchEvent(event: DomEvent): boolean {
    if (event.type !== "click" || !(this instanceof DomElement)) return this.send(event);
    this.ownerDocument.clickFromScript(this, event);
    return !event.defaultPrevented;
  }
  /** Run the listeners for an event, without its default action. */
  send(event: DomEvent): boolean {
    let stopped = false;
    let now = false;
    // A standard Event has these as read-only accessors.
    const set = (name: keyof DomEvent, value: unknown) =>
      Object.defineProperty(event, name, { value, writable: true, configurable: true });
    set("target", this);
    set("currentTarget", this);
    set("defaultPrevented", event.defaultPrevented ?? false);
    set("cancelBubble", false);
    set("stopPropagation", () => {
      stopped = true;
      event.cancelBubble = true;
    });
    set("stopImmediatePropagation" as keyof DomEvent, () => {
      event.stopPropagation();
      now = true;
    });
    set("preventDefault", () => void (event.defaultPrevented = true));
    const bubbles = event.bubbles ?? true;
    for (let node: DomNode | null = this; node && !stopped; node = node.parentNode) {
      node.invoke(event, () => now);
      if (!bubbles) return !event.defaultPrevented;
    }
    if (!stopped && this.isConnected) this.ownerDocument.bubble(event);
    return !event.defaultPrevented;
  }
}

export class DomText extends DomNode {
  readonly nodeType: number = 3;
  get nodeName() {
    return "#text";
  }
  override get nodeValue(): string {
    return this.textContent;
  }
  override set nodeValue(value: string) {
    this.textContent = value;
  }
  get length() {
    return this.textContent.length;
  }
  get data() {
    return this.textContent;
  }
  set data(value: string) {
    this.textContent = value;
  }
  /** Move the text from `offset` on into a new text after this one. */
  splitText(offset: number): DomText {
    const { data } = this;
    if (offset > data.length)
      throw new DOMException("The offset is larger than the text's length.", "IndexSizeError");
    const rest = this.ownerDocument.createTextNode(data.slice(offset));
    this.after(rest);
    this.data = data.slice(0, offset);
    return rest;
  }
  substringData(offset: number, count: number): string {
    return this.data.slice(offset, offset + count);
  }
  appendData(text: string): void {
    this.data += text;
  }
  insertData(offset: number, text: string): void {
    this.replaceData(offset, 0, text);
  }
  deleteData(offset: number, count: number): void {
    this.replaceData(offset, count, "");
  }
  replaceData(offset: number, count: number, text: string): void {
    const { data } = this;
    this.data = data.slice(0, offset) + text + data.slice(offset + count);
  }
}

export class DomComment extends DomText {
  override readonly nodeType = 8;
  override get nodeName() {
    return "#comment";
  }
}

/** What a search gives. It does not change with the page. */
export class NodeList extends Array<DomNode> {
  static get [Symbol.species]() {
    return Array;
  }
  item(index: number): DomNode | null {
    return this[index] ?? null;
  }
}

/** Holds nodes until an insertion moves them into the page. */
export class DomFragment extends DomNode {
  readonly nodeType = 11;
  querySelector(selector: string) {
    return this.ownerDocument.first(selector, this.handle);
  }
  querySelectorAll(selector: string) {
    return this.ownerDocument.query(selector, this.handle);
  }
}

const controls = /^(button|input|select|textarea)$/;
const voidElements =
  /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function serialize(node: DomNode): string {
  if (node instanceof DomComment) return `<!--${node.data}-->`;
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

const localPart = (name: string) => name.replace(/^xlink:/, "");

// Resize observers need only two numbers. The native placement query never
// calls page code. Reuse its ten-double output until the next query.
const observedBox = new Float64Array(10);
export function observedSize(target: DomElement): Float64Array {
  observedBox[2] = observedBox[3] = 0;
  native.dom_place(target.ownerDocument.pointer, target.handle, observedBox);
  return observedBox;
}

export class DomElement extends DomNode {
  get popover(): string | null {
    return popoverKind(this);
  }
  set popover(value: string | null) {
    if (value === null || value === undefined) this.removeAttribute("popover");
    else this.setAttribute("popover", value);
  }
  showPopover(options?: { source?: DomElement }): void {
    this.ownerDocument.dialogs.popovers.show(this, options?.source);
  }
  hidePopover(): void {
    if (popoverKind(this) === null)
      throw new DOMException("The element has no popover attribute.", "NotSupportedError");
    this.ownerDocument.dialogs.popovers.hide(this);
  }
  togglePopover(options?: boolean | { force?: boolean; source?: DomElement }): boolean {
    const { force, source } = typeof options === "object" ? options : { force: options, source: undefined };
    return this.ownerDocument.dialogs.popovers.toggle(this, force, source);
  }
  get popoverTargetElement(): DomElement | null {
    const id = this.getAttribute("popovertarget");
    return id ? this.ownerDocument.getElementById(id) : null;
  }
  set popoverTargetElement(target: DomElement | null) {
    if (target) this.setAttribute("popovertarget", target.id);
    else this.removeAttribute("popovertarget");
  }
  readonly nodeType = 1;
  #styleProxy?: Record<string, unknown>;
  readonly #styleMemory = new StyleMemory();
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
  // SVG code gives a namespace, which can be null. A prefix has no meaning here.
  getAttributeNS(_: string | null, name: string) {
    return this.getAttribute(localPart(name));
  }
  hasAttributeNS(_: string | null, name: string) {
    return this.hasAttribute(localPart(name));
  }
  removeAttributeNS(_: string | null, name: string) {
    return this.removeAttribute(localPart(name));
  }
  setAttributeNS(_: string | null, name: string, value: unknown) {
    this.setAttribute(localPart(name), value);
  }
  hasAttribute(name: string) {
    return this.getAttribute(name) !== null;
  }
  setAttribute(name: string, value: unknown): void {
    // What the document has. An image outside the page keeps its `src` to itself.
    const oldValue = DomElement.prototype.getAttribute.call(this, name);
    const { pointer } = this.ownerDocument;
    this.#styleMemory.clear();
    if (oldValue !== String(value))
      native.dom_set_attribute(pointer, this.handle, ...text(name), ...text(value));
    // A browser reports this even when the value stays the same.
    this.#noticed(name, oldValue);
  }
  removeAttribute(name: string): void {
    const oldValue = this.getAttribute(name);
    if (oldValue === null) return;
    this.#styleMemory.clear();
    native.dom_remove_attribute(this.ownerDocument.pointer, this.handle, ...text(name));
    this.#noticed(name, oldValue);
  }
  #noticed(attributeName: string, oldValue: string | null) {
    if (attributeName === "open" && this.localName === "details" && this.open !== (oldValue !== null))
      this.ownerDocument.toggled(this);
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
  /** A link gives the whole address, and other elements what the page wrote. */
  get href() {
    const href = this.getAttribute("href") ?? "";
    if (this.localName !== "a" || !this.hasAttribute("href")) return href;
    return URL.parse(href, this.ownerDocument.baseURI)?.href ?? href;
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
      toggle: (token: string, force?: boolean) => {
        const set = names();
        const present = set.has(token);
        const on = force === undefined ? !present : Boolean(force);
        if (on !== present) {
          if (on) set.add(token);
          else set.delete(token);
          write(set);
        }
        return on;
      },
    };
  }
  // Every element has the properties of form controls, for one class of elements.
  get type() {
    const type = this.getAttribute("type")?.toLowerCase();
    if (this.localName === "input") return type || "text";
    if (this.localName === "select") return this.multiple ? "select-multiple" : "select-one";
    return this.localName === "button" ? type || "submit" : (type ?? "");
  }
  set type(value: string) {
    this.setAttribute("type", value);
  }
  get htmlFor() {
    return this.getAttribute("for") ?? "";
  }
  set htmlFor(value: string) {
    this.setAttribute("for", value);
  }
  get tabIndex() {
    const value = Number.parseInt(this.getAttribute("tabindex") ?? "", 10);
    return Number.isNaN(value) ? (this.isFocusable ? 0 : -1) : value;
  }
  set tabIndex(value: number) {
    this.setAttribute("tabindex", value);
  }
  get maxLength() {
    return Number.parseInt(this.getAttribute("maxlength") ?? "-1", 10);
  }
  set maxLength(value: number) {
    this.setAttribute("maxlength", value);
  }
  /** Whether the player can type in this element. */
  get isTextField(): boolean {
    if (this.localName === "textarea") return true;
    return (
      this.localName === "input" &&
      !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/.test(this.type)
    );
  }
  /** The `<details>` that this summary opens. */
  get opens(): DomElement | null {
    const details = this.localName === "summary" ? (this.parentNode as DomElement | null) : null;
    if (details?.localName !== "details") return null;
    const first = (details.children as DomElement[]).find((child) => child.localName === "summary");
    return first === this ? details : null;
  }
  get isFocusable(): boolean {
    if (this.ownerDocument.dialogs.blocks(this)) return false;
    // Only code gives a dialog the focus.
    if (this.opens || (this.localName === "dialog" && this.open)) return true;
    if (controls.test(this.localName)) return !this.disabled && this.type !== "hidden";
    return this.hasAttribute("tabindex") || (this.localName === "a" && this.hasAttribute("href"));
  }
  get isSlider(): boolean {
    return this.localName === "input" && this.type === "range";
  }
  /** The value in the page's HTML, from the first time that the slider moved. */
  #start?: string | null;
  get slider() {
    return sliderOf(this, this.#start === undefined ? this.getAttribute("value") : this.#start);
  }
  /** The player moved the slider. Returns whether its value changed. */
  slide(value: number): boolean {
    const before = this.value;
    this.value = String(value);
    if (this.value === before) return false;
    this.send(makeEvent("input"));
    return true;
  }
  get valueAsNumber(): number {
    return this.value === "" ? NaN : Number(this.value);
  }
  set valueAsNumber(value: number) {
    this.value = String(value);
  }
  get max(): string {
    if (this.localName === "progress") return progressOf(this).max as unknown as string;
    if (this.localName === "meter") return meterOf(this).max as unknown as string;
    return this.getAttribute("max") ?? "";
  }
  set max(value: unknown) {
    this.setAttribute("max", value);
  }
  /** How full a progress bar is. */
  get position(): number | undefined {
    return this.localName === "progress" ? progressOf(this).position : undefined;
  }
  /** The options of a select. */
  get options(): DomElement[] | undefined {
    return this.localName === "select" ? optionsOf(this) : undefined;
  }
  get length(): number | undefined {
    return this.options?.length;
  }
  get selectedOptions(): DomElement[] | undefined {
    return this.options?.filter((option) => option.selected);
  }
  get selectedIndex(): number | undefined {
    return this.localName === "select" ? choiceOf(this) : undefined;
  }
  set selectedIndex(index: number) {
    choose(this, optionsOf(this)[index]);
  }
  add(option: DomElement, before: DomElement | number | null = null): void {
    const next = typeof before === "number" ? (this.options?.[before] ?? null) : before;
    (next?.parentNode ?? this).insertBefore(option, next);
  }
  remove(index?: number): void {
    if (index === undefined) super.remove();
    else this.options?.[index]?.remove();
  }
  /** Whether an option is the one that its select shows. */
  get selected(): boolean {
    const select = this.closest("select");
    if (!select || select.multiple) return this.hasAttribute("selected");
    return chosenOf(select) === this;
  }
  set selected(on: boolean) {
    const select = this.closest("select");
    if (!select || select.multiple) this.toggleAttribute("selected", Boolean(on));
    else if (on) choose(select, this);
    else if (this.selected) this.removeAttribute("selected");
  }
  /** The place of an option in its select. */
  get index(): number | undefined {
    if (this.localName !== "option") return undefined;
    return Math.max(0, this.closest("select")?.options!.indexOf(this) ?? 0);
  }
  get text(): string | undefined {
    return this.localName === "option" ? textOf(this) : undefined;
  }
  set text(value: string) {
    this.textContent = value;
  }
  get label(): string | undefined {
    if (!/^(option|optgroup)$/.test(this.localName)) return undefined;
    return this.getAttribute("label") ?? this.text ?? "";
  }
  set label(value: string) {
    this.setAttribute("label", value);
  }
  /** The text in Blitz's editor. An element outside the page has none yet. */
  #typed(): string | null {
    return this.ownerDocument.read((len) =>
      native.dom_value(this.ownerDocument.pointer, this.handle, len),
    );
  }
  get value(): string {
    const typed = this.isTextField ? this.#typed() : null;
    if (typed !== null) return typed;
    if (this.localName === "textarea") return this.textContent;
    if (this.localName === "progress") return progressOf(this).value as unknown as string;
    if (this.localName === "meter") return meterOf(this).value as unknown as string;
    if (this.isSlider) return String(this.slider.parse(this.getAttribute("value")));
    // As in browsers, the page does not learn where the player keeps the file.
    if (this.isFileInput) return this.#files.length ? "C:\\fakepath\\" + this.#files[0]!.name : "";
    if (this.localName === "select") return (this.multiple ? this.selectedOptions![0] : chosenOf(this))?.value ?? "";
    const value = this.getAttribute("value");
    if (value !== null) return value;
    if (this.localName === "option") return textOf(this);
    // Only controls have a value.
    if (!controls.test(this.localName)) return undefined as unknown as string;
    return /^(checkbox|radio)$/.test(this.type) ? "on" : "";
  }
  set value(value: string) {
    if (this.localName === "select") {
      choose(this, optionsOf(this).find((option) => option.value === String(value)));
      return;
    }
    if (this.isSlider) {
      const { slider } = this;
      if (this.#start === undefined) this.#start = this.getAttribute("value");
      this.setAttribute("value", slider.parse(value));
      return;
    }
    if (this.isFileInput) {
      if (String(value ?? "")) throw new DOMException("A page can only empty a file input", "InvalidStateError");
      this.files = [];
      return;
    }
    if (!this.isTextField) {
      this.setAttribute("value", value);
      return;
    }
    const multiline = this.localName === "textarea";
    const wanted = multiline ? String(value ?? "") : String(value ?? "").replace(/[\r\n]/g, "");
    const typed = this.#typed();
    if (typed !== null) {
      if (typed !== wanted)
        native.dom_set_value(this.ownerDocument.pointer, this.handle, ...text(wanted));
    } else if (multiline) this.textContent = wanted;
    else this.setAttribute("value", wanted);
  }
  get isFileInput(): boolean {
    return this.localName === "input" && this.type === "file";
  }
  /** What the player chose in a file input. */
  #files: readonly File[] = [];
  get files(): ReturnType<typeof fileList> | null | undefined {
    if (this.localName !== "input") return undefined;
    return this.isFileInput ? fileList(this.#files) : null;
  }
  set files(files: Iterable<File> | null | undefined) {
    if (!this.isFileInput || !files) return;
    this.#files = [...files];
    const names = this.#files.map((file) => file.name + "\0").join("");
    native.dom_set_files(this.ownerDocument.pointer, this.handle, ...text(names));
  }
  get accept(): string {
    return this.getAttribute("accept") ?? "";
  }
  set accept(value: string) {
    this.setAttribute("accept", value);
  }
  /** Take the value of the page's HTML again, where Blitz has not. */
  resetValue(): void {
    if (this.isFileInput) this.#files = [];
    else if (this.isSlider && this.#start !== undefined) {
      if (this.#start === null) this.removeAttribute("value");
      else this.setAttribute("value", this.#start);
      this.#start = undefined;
    } else if (this.localName === "select") resetChoice(this);
  }
  get checked(): boolean {
    const state = native.dom_checked(this.ownerDocument.pointer, this.handle);
    return state < 0 ? this.hasAttribute("checked") : state === 1;
  }
  set checked(on: boolean) {
    const { pointer } = this.ownerDocument;
    if (on && this.type === "radio")
      for (const other of this.radios()) if (other !== this) other.checked = false;
    if (native.dom_checked(pointer, this.handle) < 0) this.toggleAttribute("checked", Boolean(on));
    else native.dom_set_checked(pointer, this.handle, Boolean(on));
  }
  /** Neither on nor off. Only a script can set it, and a click ends it. */
  get indeterminate(): boolean {
    return this.hasAttribute("hylo-indeterminate");
  }
  set indeterminate(on: boolean) {
    if (this.indeterminate !== Boolean(on)) this.toggleAttribute("hylo-indeterminate", Boolean(on));
  }
  /** The radio buttons of which one can be on. */
  radios(): DomElement[] {
    const { form, name } = this;
    if (!name) return [];
    return this.ownerDocument
      .query("input")
      .filter((other) => other.type === "radio" && other.name === name && other.form === form);
  }
  get form(): DomElement | null {
    const id = this.getAttribute("form");
    return id ? this.ownerDocument.getElementById(id) : this.closest("form");
  }
  /** The control that a label belongs to. */
  get control(): DomElement | null {
    if (this.localName !== "label") return null;
    if (this.htmlFor) return this.ownerDocument.getElementById(this.htmlFor);
    return this.querySelector("button,input,select,textarea");
  }
  get elements(): DomElement[] {
    const controls = 'button,fieldset,input:not([type="image" i]),output,select,textarea';
    if (this.localName !== "form") return this.querySelectorAll(controls);
    // A control elsewhere in the page can name its form.
    const root = this.isConnected ? this.ownerDocument : this;
    return root.querySelectorAll(controls).filter((control) => control.form === this);
  }
  requestSubmit(submitter: DomElement | null = null): void {
    if (this.send(makeEvent("submit", { submitter }))) this.ownerDocument.sendForm(this, submitter);
  }
  submit(): void {
    this.ownerDocument.sendForm(this, null);
  }
  reset(): void {
    if (this.localName !== "form" || !this.send(makeEvent("reset"))) return;
    native.dom_reset(this.ownerDocument.pointer, this.handle);
    resetParts(this.ownerDocument, this);
  }
  #selection(): Uint32Array {
    const out = new Uint32Array(2);
    native.dom_selection(this.ownerDocument.pointer, this.handle, out);
    return out;
  }
  get #selectable() {
    return this.isTextField && this.type !== "number" && this.type !== "email";
  }
  get selectionStart(): number | null {
    return this.#selectable ? this.#selection()[0]! : null;
  }
  set selectionStart(start: number | null) {
    this.setSelectionRange(start ?? 0, Math.max(start ?? 0, this.selectionEnd ?? 0));
  }
  get selectionEnd(): number | null {
    return this.#selectable ? this.#selection()[1]! : null;
  }
  set selectionEnd(end: number | null) {
    this.setSelectionRange(Math.min(this.selectionStart ?? 0, end ?? 0), end ?? 0);
  }
  setSelectionRange(start: number, end: number): void {
    native.dom_select(this.ownerDocument.pointer, this.handle, Math.min(start, end), end);
  }
  select(): void {
    if (!this.isTextField) return;
    this.focus();
    this.setSelectionRange(0, this.value.length);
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
    const { ownerDocument: document } = this;
    return (this.#styleProxy ??= styleDeclaration(
      (action, name, value) => {
        const watched = document.observers.size > 0 && styleActions.indexOf(action) > 3;
        const old = watched ? this.getAttribute("style") : null;
        const result = document.style(this, [], action, name, value);
        if (watched && result !== null) this.#noticed("style", old);
        return result;
      },
      (name) => document.knowsProperty(name),
      null,
      this.#styleMemory,
    ));
  }
  set style(css: unknown) {
    this.style.cssText = css;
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
  insertAdjacentText(position: string, data: string): void {
    this.insertAdjacentElement(position, this.ownerDocument.createTextNode(data) as never);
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
      ...text(matchStates(selector)),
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
    this.replaced(() => {
      native.dom_set_inner_html(this.ownerDocument.pointer, this.handle, ...text(html));
      this.ownerDocument.controlsInserted();
    });
  }

  querySelector(selector: string) {
    return this.ownerDocument.first(selector, this.handle);
  }
  querySelectorAll(selector: string) {
    return this.ownerDocument.query(selector, this.handle);
  }

  /** The box as if nothing had a transform, and the matrix of the transforms. */
  place() {
    const out = new Float64Array([0, 0, 0, 0, 1, 0, 0, 1, 0, 0]);
    native.dom_place(this.ownerDocument.pointer, this.handle, out);
    const [x, y, width, height] = out as unknown as [number, number, number, number];
    return { box: { x, y, width, height }, matrix: out.subarray(4) as unknown as Matrix };
  }
  getBoundingClientRect() {
    const { box, matrix } = this.place();
    const { x, y, width, height } = around(box, matrix);
    return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height };
  }
  /** A point of the window, from the corner of this element's box and without its transforms. */
  toLocal(x: number, y: number): { x: number; y: number } {
    const { box, matrix } = this.place();
    const [a, b, c, d, e, f] = matrix;
    const size = a * d - b * c;
    // An element without a size cannot be under the pointer, but a script can send it an event.
    if (!size) return { x: x - box.x, y: y - box.y };
    const [dx, dy] = [x - e, y - f];
    return { x: (d * dx - c * dy) / size - box.x, y: (a * dy - b * dx) / size - box.y };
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
  animate(keyframes: Keyframes, options: number | (AnimateOptions & { timeline?: never }) = {}): ScriptAnimation {
    const animation = new ScriptAnimation(new KeyframeEffect(this, keyframes, options));
    if (typeof options === "object") {
      animation.id = options.id ?? "";
      if (options.playbackRate !== undefined) animation.playbackRate = options.playbackRate;
    }
    animation.play();
    return animation;
  }
  getAnimations(options: { subtree?: boolean } = {}): ScriptAnimation[] {
    return this.ownerDocument.animations.all(this, options.subtree);
  }
  /** Fill the window, and the window the screen. */
  requestFullscreen(): Promise<void> {
    if (!this.isConnected) return Promise.reject(new TypeError("Element is not connected"));
    return this.ownerDocument.showFullscreen(this);
  }
  /** Get how far the pointer moves, without a place where it stops. */
  requestPointerLock(): Promise<void> {
    if (!this.isConnected) return Promise.reject(new TypeError("Element is not connected"));
    return this.ownerDocument.lockPointer(this);
  }
  /** An inline element has a box in each line that it is in. */
  getClientRects(): DOMRect[] {
    if (!this.checkVisibility()) return [];
    const { x, y, width, height } = this.getBoundingClientRect();
    const lines = this.#isInline ? this.#lines() : [];
    return lines.length > 1 ? lines : [new DOMRect(x, y, width, height)];
  }
  #lines(): DOMRect[] {
    return this.ownerDocument.rects(this, (out, capacity) =>
      native.dom_line_rects(this.ownerDocument.pointer, this.handle, out, capacity),
    );
  }
  #computed(name: string): string {
    return this.ownerDocument.computed(this, name);
  }
  get #isInline(): boolean {
    return this.#computed("display") === "inline" && !/^(canvas|img|svg)$/.test(this.localName);
  }
  /** The size inside the borders. For the root, that is the window's. */
  get clientWidth() {
    if (this.localName === "html") return this.ownerDocument.width;
    return this.#isInline ? 0 : Math.round(this.#scroll()[4]!);
  }
  get clientHeight() {
    if (this.localName === "html") return this.ownerDocument.height;
    return this.#isInline ? 0 : Math.round(this.#scroll()[5]!);
  }
  #clientBorder(side: "left" | "top") {
    if (this.#isInline || !native.dom_visible(this.ownerDocument.pointer, this.handle, 0)) return 0;
    return Math.round(parseFloat(this.#computed(`border-${side}-width`)) || 0);
  }
  get clientLeft() {
    return this.#clientBorder("left");
  }
  get clientTop() {
    return this.#clientBorder("top");
  }
  get offsetWidth() {
    return Math.round(this.place().box.width);
  }
  get offsetHeight() {
    return Math.round(this.place().box.height);
  }
  /** The element that `offsetLeft` and `offsetTop` count from. */
  get offsetParent(): DomElement | null {
    if (/^(html|body)$/.test(this.localName) || !this.isConnected) return null;
    if (!this.checkVisibility() || this.#computed("position") === "fixed") return null;
    const isStatic = this.#computed("position") === "static";
    let node = this.parentNode;
    while (node instanceof DomElement) {
      if (node.localName === "body" || node.#computed("position") !== "static") return node;
      if (isStatic && /^(td|th|table)$/.test(node.localName)) return node;
      node = node.parentNode;
    }
    return null;
  }
  // Transforms do not count here.
  #offset(side: "left" | "top"): number {
    const parent = this.offsetParent;
    const { pointer } = this.ownerDocument;
    if (!parent && !native.dom_visible(pointer, this.handle, 0)) return 0;
    const axis = side === "left" ? "x" : "y";
    // An inline element in several lines is where the first of them is.
    const line = new Float64Array(4);
    const isInLine = this.#isInline && Number(native.dom_line_rects(pointer, this.handle, line, 1)) > 0;
    const at = isInLine ? line[side === "left" ? 0 : 1]! : this.place().box[axis];
    if (!parent || parent.localName === "body") {
      const root = this.ownerDocument.documentElement;
      return Math.round(at + (side === "left" ? root.scrollLeft : root.scrollTop));
    }
    const [border, scroll] =
      side === "left" ? [parent.clientLeft, parent.scrollLeft] : [parent.clientTop, parent.scrollTop];
    return Math.round(at - parent.place().box[axis] - border + scroll);
  }
  get offsetLeft() {
    return this.#offset("left");
  }
  get offsetTop() {
    return this.#offset("top");
  }
  get isSvg(): boolean {
    const shapes = /^(svg|g|path|circle|ellipse|line|polyline|polygon|rect|use|defs|symbol|tspan)$/;
    return shapes.test(this.localName) || !!this.closest("svg");
  }
  get namespaceURI(): string {
    return this.isSvg ? "http://www.w3.org/2000/svg" : "http://www.w3.org/1999/xhtml";
  }
  /** The attributes as they are now. */
  get attributes(): { name: string; value: string }[] {
    return this.getAttributeNames().map((name) => ({ name, value: this.getAttribute(name)! }));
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
  /** The event follows with the next frame. */
  scrollTo(x: number | ScrollPlace = {}, y?: number): void {
    const [left, top] = this.#scroll() as [number, number];
    const to: ScrollPlace = typeof x === "object" ? x : { left: x, top: y };
    const { pointer } = this.ownerDocument;
    const how = to.behavior === "smooth" ? 2 : to.behavior === "instant" ? 1 : 0;
    native.dom_scroll_to(pointer, this.handle, Number(to.left ?? left), Number(to.top ?? top), how);
  }
  scrollBy(x: number | ScrollPlace = {}, y?: number): void {
    const by: ScrollPlace = typeof x === "object" ? x : { left: x, top: y };
    this.scrollTo({ ...by, left: this.scrollLeft + (by.left ?? 0), top: this.scrollTop + (by.top ?? 0) });
  }
  scrollIntoView(options?: boolean | { block?: string; inline?: string; behavior?: string }): void {
    const behavior = typeof options === "object" ? options.behavior : undefined;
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
      const { clientLeft, clientTop, clientWidth, clientHeight } = node;
      const { left, right, top, bottom } = this.getBoundingClientRect();
      // Both in the pixels of the element that scrolls, which can be larger or smaller.
      const corners = [node.toLocal(left, top), node.toLocal(right, bottom)] as const;
      const [xs, ys] = [corners.map(({ x }) => x - clientLeft), corners.map(({ y }) => y - clientTop)];
      node.scrollBy({
        left: distance(inline, Math.min(...xs), Math.max(...xs), clientWidth),
        top: distance(block, Math.min(...ys), Math.max(...ys), clientHeight),
        behavior,
      });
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
    if (this.isFocusable && this.isConnected) this.ownerDocument.setFocus(this);
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.setFocus(null);
  }
  click() {
    if (!this.disabled) this.dispatchEvent(makeEvent("click"));
  }
  setPointerCapture(_id?: number) {
    native.dom_capture(this.ownerDocument.pointer, this.handle, true);
  }
  releasePointerCapture(_id?: number) {
    native.dom_capture(this.ownerDocument.pointer, this.handle, false);
  }
  hasPointerCapture(_id?: number) {
    return native.dom_has_capture(this.ownerDocument.pointer, this.handle);
  }
  /**
   * Blitz reads a linked stylesheet when the link enters the page, and tells no
   * one. Vite waits for the event before it runs a module that has styles.
   */
  override inserted() {
    if (this.localName !== "link" || this.rel.toLowerCase() !== "stylesheet" || !this.href) return;
    const { baseUrl } = this.ownerDocument;
    const url = new URL(inApp(this.href, baseUrl), baseUrl || "file:///");
    const type = url.protocol !== "file:" || existsSync(url) ? "load" : "error";
    setImmediate(() =>
      this.invoke({ type, target: this, preventDefault() {}, stopPropagation() {} }),
    );
  }
  get sheet(): CssSheet | null {
    return this.localName === "style" || this.localName === "link" ? sheetOf(this) : null;
  }
  /** Vite's preload helper asks a link element for this before polyfilling. */
  get relList() {
    return { supports: (token: string) => token === "modulepreload" };
  }
}

reflectAttributes(DomElement.prototype);

export type Rect = { x: number; y: number; width: number; height: number };
/** As in CSS's `matrix()`. */
type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];
/** The box around a box that a matrix moved. */
export function around({ x, y, width, height }: Rect, [a, b, c, d, e, f]: Matrix): Rect {
  const across = [x, x + width].map((v) => [a * v, b * v] as const);
  const down = [y, y + height].map((v) => [c * v + e, d * v + f] as const);
  const [xs, ys] = ([0, 1] as const).map((i) => across.flatMap((p) => down.map((q) => p[i] + q[i])));
  const [left, top] = [Math.min(...xs!), Math.min(...ys!)];
  return { x: left, y: top, width: Math.max(...xs!) - left, height: Math.max(...ys!) - top };
}

/** Where the middle of a slider's thumb can be: `room` pixels from half a thumb after `left`.
 *  Both are in the slider's own pixels, see `toLocal`. */
function track(slider: DomElement) {
  const style = getComputedStyle(slider);
  const side = (name: string) => Number.parseFloat(String(style[name])) || 0;
  const { width } = slider.place().box;
  const edges = side("borderLeftWidth") + side("borderRightWidth");
  const thumb = Number.parseFloat(String(getComputedStyle(slider, "::after").width)) || 0;
  return { left: side("borderLeftWidth"), room: width - edges - thumb, thumb };
}

/** The styles that apply to an element. They stay current, as in a browser. */
export function getComputedStyle(
  element: DomElement,
  pseudo?: string | null,
): Record<string, unknown> {
  // The style must keep its element alive.
  const { ownerDocument } = element;
  const part = /^::?(before|after)$/.exec(pseudo ?? "")?.[1];
  const prefix = part ? `::${part} ` : "";
  const value = (name: string) => {
    ownerDocument.animations.apply();
    return (
      ownerDocument.read((len) =>
        native.dom_computed(ownerDocument.pointer, element.handle, ...text(prefix + name), len),
      ) ?? ""
    );
  };
  const names = () =>
    ownerDocument.read((len) => native.dom_css_names(ownerDocument.pointer, len))!.split("\n");
  return styleDeclaration(
    (action, name) =>
      action === "value" ? value(name!) : action === "names" ? names().join("\n") : action === "text" ? "" : null,
    (name) => ownerDocument.knowsProperty(name),
  );
}

for (const name of ["min", "low", "high", "optimum"] as const)
  Object.defineProperty(DomElement.prototype, name, {
    configurable: true,
    get(this: DomElement) {
      if (this.localName === "meter") return meterOf(this)[name];
      return name === "min" ? (this.getAttribute(name) ?? "") : undefined;
    },
    set(this: DomElement, value: unknown) {
      this.setAttribute(name, value);
    },
  });
// Properties that only read and write an attribute.
for (const name of ["name", "placeholder", "title", "alt", "step", "autocomplete"])
  Object.defineProperty(DomElement.prototype, name, {
    configurable: true,
    get(this: DomElement) {
      return this.getAttribute(name) ?? "";
    },
    set(this: DomElement, value: unknown) {
      this.setAttribute(name, value);
    },
  });
for (const name of ["disabled", "readOnly", "required", "autofocus", "multiple", "open", "inert"])
  Object.defineProperty(DomElement.prototype, name, {
    configurable: true,
    get(this: DomElement) {
      return this.hasAttribute(name);
    },
    set(this: DomElement, on: unknown) {
      this.toggleAttribute(name, Boolean(on));
    },
  });
export interface DomElement {
  name: string;
  placeholder: string;
  title: string;
  alt: string;
  min: string;
  max: string;
  step: string;
  autocomplete: string;
  disabled: boolean;
  readOnly: boolean;
  required: boolean;
  autofocus: boolean;
  multiple: boolean;
  open: boolean;
  inert: boolean;
}

const quiet = /^(pointer|mouse)(enter|leave)$|^(focus|blur|scroll|scrollend|load|error|toggle|beforetoggle|cancel|close|command)$/;
const eventClass = (type: string) => {
  if (/^(pointer|gotpointer|lostpointer|click|auxclick|contextmenu)/.test(type))
    return eventClasses.PointerEvent;
  if (/^(mouse|dblclick)/.test(type)) return eventClasses.MouseEvent;
  if (type === "wheel") return eventClasses.WheelEvent;
  if (type.startsWith("key")) return eventClasses.KeyboardEvent;
  if (/^(focus|blur)/.test(type)) return eventClasses.FocusEvent;
  if (/^(drag|drop)/.test(type)) return eventClasses.DragEvent;
  if (/^(copy|cut|paste)$/.test(type)) return eventClasses.ClipboardEvent;
  if (type.startsWith("composition")) return eventClasses.CompositionEvent;
  if (type === "submit") return eventClasses.SubmitEvent;
  if (/^(before)?input$/.test(type)) return eventClasses.InputEvent;
  if (type === "command") return eventClasses.CommandEvent;
  if (/^(before)?toggle$/.test(type)) return eventClasses.ToggleEvent;
  if (type.startsWith("transition")) return eventClasses.TransitionEvent;
  if (type.startsWith("animation")) return eventClasses.AnimationEvent;
  return eventClasses.UIEvent;
};
/** An event as a browser makes it. */
function makeEvent(type: string, fields: object = {}): DomEvent {
  const Class = eventClass(type);
  const { newState } = fields as { newState?: string };
  const cancelable = newState !== "closed" && !/^(toggle|close)$/.test(type);
  const init = { ...fields, bubbles: !quiet.test(type), cancelable };
  return new Class(type, init) as unknown as DomEvent;
}

/** A box changes before its listeners run. Returns how to change it back. */
function toggleBox(box: DomElement): (() => void) | undefined {
  if (box.localName !== "input" || box.disabled) return;
  const { type, checked, indeterminate } = box;
  if (type === "checkbox") {
    box.checked = !checked;
    box.indeterminate = false;
    return () => {
      box.checked = checked;
      box.indeterminate = indeterminate;
    };
  }
  if (type !== "radio" || checked) return;
  const before = box.radios().find((other) => other.checked);
  box.checked = true;
  return () => {
    box.checked = false;
    if (before) before.checked = true;
  };
}

const modifierBits = (e: Modifiers) =>
  Number(!!e.shiftKey) | (Number(!!e.ctrlKey) << 1) | (Number(!!e.altKey) << 2) | (Number(!!e.metaKey) << 3);
type ScrollPlace = { left?: number | undefined; top?: number | undefined; behavior?: string | undefined };
type Modifiers = { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean };
type PointerFields = Modifiers & {
  clientX: number;
  clientY: number;
  button: number;
  buttons: number;
  /** Left out for a mouse. */
  pointerType?: string;
  movementX?: number;
  movementY?: number;
};
type WheelFields = Modifiers & {
  clientX: number;
  clientY: number;
  deltaX: number;
  deltaY: number;
};
type KeyFields = Modifiers & { key: string; code: string; repeat: boolean };
/** `keyCode` of the keys that print a sign, from their place on the keyboard. */
const legacyKeyCodes: Record<string, number> = {
  Semicolon: 186,
  Equal: 187,
  Comma: 188,
  Minus: 189,
  Period: 190,
  Slash: 191,
  Backquote: 192,
  BracketLeft: 219,
  Backslash: 220,
  BracketRight: 221,
  Quote: 222,
};
for (let digit = 0; digit < 10; digit++) legacyKeyCodes["Digit" + digit] = 48 + digit;
const pointerKinds = ["move", "down", "up", "cancel"] as const;

export class DomDocument {
  readonly pointer: Pointer;
  readonly observers = new Set<MutationObserver>();
  readonly intersectionObservers = new Set<IntersectionObserver>();
  readonly resizeObservers = new Set<ResizeObserver>();
  readonly root: DomNode;
  /** Pass an event on to the listeners of the document and the window. */
  bubble: (event: DomEvent) => void = () => {};
  /** A phone answers some of Blitz's events itself and sends its own to the page. */
  answersPointer?: (type: string) => boolean;
  /** The player's input that Blitz is handling. */
  #input: object = {};
  #clicks = { count: 0, time: 0, x: 0, y: 0 };
  /** The element whose focus the page knows of. */
  #focused: DomElement | undefined;
  /** A click that the page's code makes. */
  #made: { target: DomElement; event: DomEvent } | undefined;
  #errors: unknown[] = [];
  #depth = 0;
  // Blitz calls this only while one of the functions below runs.
  #listener = new JSCallback(
    (name: Pointer, size: number, handle: number, other: number, detail: Pointer, length: number) => {
      try {
        const type = new CString(name, 0, Number(size)).toString();
        const data = Number(length) ? new CString(detail, 0, Number(length)).toString() : "";
        return this.#receive(type, handle, other, data);
      } catch (error) {
        this.#errors.push(error);
        return false;
      }
    },
    { args: ["ptr", "usize", "u32", "u32", "ptr", "usize"], returns: "bool" },
  );
  /** Call Blitz. An error in a listener must not pass through native code. */
  #drive(input: object, call: () => void): void {
    const outer = this.#input;
    this.#input = input;
    this.#depth++;
    try {
      call();
    } finally {
      this.#input = outer;
      this.#depth--;
    }
    if (!this.#depth && this.#errors.length) throw this.#errors.splice(0)[0];
  }

  /** Send an event of Blitz to the page. Returns whether the page prevented its action. */
  #receive(type: string, handle: number, other: number, data: string): boolean {
    let found = this.wrap(handle);
    // Without a focused element, Blitz sends the keys to the root and browsers to the body.
    if (type.startsWith("key") && found === this.documentElement) found = this.body;
    if (!(found instanceof DomElement)) return false;
    if (type === "selectionchange" && found === this.documentElement) {
      this.notify(type, false);
      return false;
    }
    if (type === "windowfocus" || type === "windowblur") return false;
    if (this.#list?.has(found)) return false;
    const target = this.dialogs.behind(found);
    // Blitz can focus an element that a browser does not, such as a canvas.
    if (type === "blur") this.#left = this.#focused;
    if (/^(focus|blur)/.test(type) && !target.isFocusable && this.#left !== target) return false;
    if (type === "focus") this.#focused = target;
    if (type === "blur") this.#focused = undefined;
    if (type === "blur" && this.#list?.select === target) this.#closeList();
    const control = target.closest("button,input,select,textarea");
    if (control?.disabled && /^(mouse|click|dblclick|auxclick)/.test(type)) return true;
    const made = type === "click" && this.#made?.target === target ? this.#made.event : undefined;
    if (made) this.#made = undefined;
    // `animate.ts` announces these itself.
    if (type.startsWith("animation") && data.startsWith("hylo-")) return false;
    const { key, repeat } = this.#input as Partial<KeyFields>;
    if (type === "submit" && key === "Enter" && !this.#submitting) {
      // Enter in a field clicks the form's button, if there is one.
      const button = target.elements.find((element) => element.type === "submit");
      if (button) {
        this.#submitting = true;
        button.click();
        this.#submitting = false;
        return true;
      }
    }
    const undo = type === "click" ? toggleBox(target) : undefined;
    const event = made ?? makeEvent(type, this.#fields(type, target, other, data));
    if (type.startsWith("drag") && this.transfer)
      this.transfer.start(dropEffects[native.dom_drop_effect(this.pointer, 9)]!);
    if (!target.send(event)) {
      undo?.();
      // The page's own text goes to the clipboard.
      if (/^(copy|cut)$/.test(type)) this.#copied = this.#clipboard!.getData("text/plain");
      return true;
    }
    if (type === "reset") resetParts(this, target);
    if (type === "compositionupdate" && this.#previewing) this.#previewed(target, data);
    // As in browsers, a file input takes files that the page does not.
    if (target.isFileInput && !target.disabled && this.transfer?.types.includes("Files")) {
      if (type === "dragover") return true;
      if (type === "drop") this.#give(target, this.transfer.files);
    }
    if (undo) {
      this.#typed = { inputType: "", data: null };
      target.send(makeEvent("input"));
      target.send(makeEvent("change"));
    }
    if (type === "submit") {
      this.sendForm(target, this.wrap(other) as DomElement | null);
      return true;
    }
    if (type === "keydown" && this.dialogs.key(key!, Boolean((this.#input as KeyFields).shiftKey))) return true;
    if (type === "mousedown") {
      // A press on a part of a dialog that takes no focus gives it to the dialog.
      let holder: DomNode | null = target;
      while (holder instanceof DomElement && !holder.isFocusable) holder = holder.parentNode;
      if (holder instanceof DomElement && holder.localName === "dialog") {
        this.setFocus(holder);
        return true;
      }
    }
    if (type === "pointerdown" && (target.isSlider || target.localName === "select")) {
      const { clientX, clientY } = this.#input as PointerFields;
      this.#pressed = { x: clientX, y: clientY };
    }
    if (type === "mousedown" && target.isSlider && (this.#input as PointerFields).button === 0)
      this.#grab(target, this.#pressed!);
    if (/^(pointerdown|mouseup)$/.test(type)) this.dialogs.pointer(type, found);
    if (type === "mouseup") this.#letGo();
    if (target.localName === "select" && !target.multiple) {
      if (type === "mousedown" && (this.#input as PointerFields).button === 0) this.#openList(target);
      // Browsers act on a letter after `keypress`, and on another key after `keydown`.
      const acts = type === (key?.length === 1 ? "keypress" : "keydown");
      if (acts && this.#selectKey(target)) return true;
    }
    if (type === "keydown" && target.isSlider) {
      const value = target.slider.after(key!, target.valueAsNumber);
      if (value !== undefined) {
        if (target.slide(value)) target.send(makeEvent("change"));
        return true;
      }
    }
    if (type === "click") {
      if (/^(checkbox|radio)$/.test(target.type) && target.localName === "input") {
        if (!made && this.#clicks.count === 2 && !key)
          target.send(makeEvent("dblclick", this.#fields("dblclick", target, 0, "")));
        return true;
      }
      if (target.isFileInput) {
        void this.chooseFiles(target);
        return true;
      }
      const labelled = target.closest("label")?.control;
      if (labelled && !labelled.contains(target)) {
        if (!labelled.disabled) {
          labelled.focus();
          const { detail } = event as { detail?: number };
          labelled.dispatchEvent(makeEvent("click", { detail }));
        }
        return true;
      }
    }
    if (type === "click") {
      const link = target.closest("a") as DomElement | null;
      if (link?.hasAttribute("href") && this.follow) {
        this.follow(link);
        return true;
      }
      const button = target.closest("button");
      if (button && (this.dialogs.command(button) || this.dialogs.popovers.press(button))) {
        // Blitz sends none after a click that did something else.
        if (!made && this.#clicks.count === 2 && !key)
          target.send(makeEvent("dblclick", this.#fields("dblclick", target, 0, "")));
        return true;
      }
      const summary = target.closest("a,button,input,label,select,textarea,summary");
      const details = summary?.opens;
      if (details) {
        details.open = !details.open;
        return true;
      }
    }
    // As in browsers, Tab selects the text of the field that it moves to.
    if (type === "focusin" && key === "Tab" && target.localName === "input") target.select();
    if (target.isFocusable && !target.isTextField && !repeat) {
      const link = target.localName === "a";
      const box = /^(checkbox|radio)$/.test(target.type);
      const presses = link || /^(button|input|summary)$/.test(target.localName);
      if (presses && type === "keypress" && key === "Enter" && !box) target.click();
      if (presses && type === "keyup" && key === " " && !link) target.click();
    }
    // Browsers also announce the line break that a single-line field does not take.
    if (type === "keypress" && key === "Enter" && target.isTextField && target.localName === "input")
      return !target.send(makeEvent("beforeinput", { inputType: "insertLineBreak", data: null }));
    return false;
  }
  #fields(type: string, target: DomElement, other: number, data: string): object {
    if (type === "beforeinput" || type === "input") {
      // Blitz tells what is typed before it is, and not again after.
      if (type === "beforeinput") {
        const at = data.indexOf("\n");
        this.#typed = { inputType: data.slice(0, at), data: data.slice(at + 1) || null };
      }
      return this.#typed;
    }
    if (type === "submit") return { submitter: this.wrap(other) };
    if (type.startsWith("composition")) return { data };
    if (/^(transition|animation)/.test(type)) {
      const [name, elapsedTime, pseudoElement] = data.split("\n");
      const key = type.startsWith("transition") ? "propertyName" : "animationName";
      return { [key]: name, elapsedTime: Number(elapsedTime), pseudoElement };
    }
    if (/^(copy|cut|paste)$/.test(type)) {
      this.#clipboard = type === "paste" ? DataTransfer.withText(data) : new DataTransfer();
      return { clipboardData: this.#clipboard };
    }
    if (type.startsWith("key")) {
      const charCode = type === "keypress" ? other : 0;
      // Blitz knows the keys that print no character, letters and digits.
      const keyCode = other || legacyKeyCodes[(this.#input as KeyFields).code] || 0;
      return { ...this.#input, keyCode, which: keyCode, charCode };
    }
    if (!/^(pointer|gotpointer|lostpointer|mouse|wheel|click|auxclick|contextmenu|dblclick|drag|drop)/.test(type))
      return {};
    const input = this.#input as PointerFields;
    const { clientX = 0, clientY = 0, button } = input;
    let place: { x: number; y: number } | undefined;
    const local = () => (place ??= target.toLocal(clientX, clientY));
    const fields: Record<string, unknown> = {
      ...input,
      pageX: clientX,
      pageY: clientY,
      screenX: clientX,
      screenY: clientY,
      button: type === "pointermove" ? -1 : Math.max(0, button ?? 0),
      detail: /click$|^mouse(down|up)$/.test(type) ? this.#clicks.count : 0,
      relatedTarget: /^(pointer|mouse)(over|out|enter|leave)$/.test(type) ? this.wrap(other) : null,
      ...(/^(drag|drop)/.test(type) && { dataTransfer: this.transfer }),
    };
    // Constructing the event reads offsetX and offsetY. Avoid a layout for each
    // element of the hit path when the phone will use only the event type.
    if (this.answersPointer?.(type)) return fields;
    Object.defineProperties(fields, {
      offsetX: { enumerable: true, get: () => local().x - target.clientLeft },
      offsetY: { enumerable: true, get: () => local().y - target.clientTop },
    });
    return fields;
  }
  #submitting = false;
  /** What lost the focus last. */
  #left?: DomElement;
  #typed: { inputType: string; data: string | null } = { inputType: "", data: null };

  /** Of the window, in CSS pixels. */
  height: number;
  width: number;
  /** Gets the errors of the page's listeners. Without it, they reach the caller. */
  report?: (error: unknown) => void;
  guard(work: () => void): void {
    try {
      work();
    } catch (error) {
      if (!this.report) throw error;
      this.report(error);
    }
  }
  readonly animations = new Animations(this);
  readonly timeline = { get currentTime() { return performance.now(); } };
  getAnimations = () => this.animations.all();
  /** Give an element a mark of the host, without telling the page's observers. */
  mark(element: DomElement, id: string | null): void {
    const name = text("hylo-animated");
    if (id === null) native.dom_remove_attribute(this.pointer, element.handle, ...name);
    else native.dom_set_attribute(this.pointer, element.handle, ...name, ...text(id));
  }
  readonly dialogs = new Dialogs(this, (target, type, fields) => target.send(makeEvent(type, fields)));
  /** Changed `<details>`, with whether each was open when the page last heard. */
  #toggles = new Map<DomElement, boolean>();
  toggled(details: DomElement): void {
    if (!this.#toggles.has(details)) this.#toggles.set(details, !details.open);
    // Of those with the same name, only one is open.
    if (!details.open || !details.name) return;
    for (const other of this.query("details[open]"))
      if (other !== details && other.name === details.name) other.open = false;
  }
  #sendToggles(): void {
    const state = (open: boolean) => (open ? "open" : "closed");
    const toggles = [...this.#toggles];
    this.#toggles.clear();
    for (const [details, before] of toggles) {
      const fields = { oldState: state(before), newState: state(details.open) };
      details.send(makeEvent("toggle", fields));
    }
  }
  /** The open list of a select. */
  #list?: OptionList;
  #openList(select: DomElement): void {
    this.#closeList();
    this.#list = new OptionList(select, (index) => {
      this.#closeList();
      if (index !== undefined) this.#pick(select, index);
    }, (this.#input as PointerFields).pointerType === "touch");
  }
  #closeList(): void {
    this.#list?.close();
    this.#list = undefined;
  }
  #pick(select: DomElement, index: number): void {
    if (index === select.selectedIndex) return;
    select.selectedIndex = index;
    this.#typed = { inputType: "", data: null };
    select.send(makeEvent("input"));
    select.send(makeEvent("change"));
  }
  /** Returns whether the key did something to the closed select. */
  #selectKey(select: DomElement): boolean {
    const { key, altKey, ctrlKey, metaKey } = this.#input as KeyFields;
    if (ctrlKey || metaKey) return false;
    const arrow = key === "ArrowDown" || key === "ArrowUp";
    const mac = process.platform === "darwin";
    const index = arrow && (mac || altKey) ? undefined : optionAfter(select, key, select.selectedIndex!);
    // On a Mac only letters change a closed select.
    if (index !== undefined && (!mac || key.length === 1)) this.#pick(select, index);
    else if (arrow || key === " ") this.#openList(select);
    else return false;
    return true;
  }

  /** The slider that the player drags, and where in its thumb the pointer took it. */
  #sliding?: { slider: DomElement; from: string; offset: number };
  /** Where the player pressed a slider or a select. */
  #pressed?: { x: number; y: number };
  #slideTo(at: { x: number; y: number }): void {
    const { slider, offset } = this.#sliding!;
    const { x } = slider.toLocal(at.x, at.y);
    const { left, room, thumb } = track(slider);
    const { min, max } = slider.slider;
    if (room > 0) slider.slide(min + ((x - offset - left - thumb / 2) / room) * (max - min));
  }
  #letGo(): void {
    const { slider, from } = this.#sliding ?? {};
    this.#sliding = undefined;
    if (slider && slider.value !== from) slider.send(makeEvent("change"));
  }
  #grab(slider: DomElement, at: { x: number; y: number }): void {
    const { x } = slider.toLocal(at.x, at.y);
    const { left, room, thumb } = track(slider);
    const { min, max } = slider.slider;
    const ratio = max > min ? (slider.valueAsNumber - min) / (max - min) : 0;
    const offset = x - (left + thumb / 2 + ratio * room);
    // A press beside the thumb moves its middle to the pointer.
    const held = Math.abs(offset) <= thumb / 2;
    this.#sliding = { slider, from: slider.value, offset: held ? offset : 0 };
    if (!held) this.#slideTo(at);
  }

  #activated = -Infinity;
  /** Whether the player pressed something a moment ago, as `navigator.userActivation` tells. */
  get isActivated(): boolean {
    return performance.now() - this.#activated < 5000;
  }
  /** The player pressed something. A phone calls it when a finger lifts, before `pointerup`. */
  activate(): void {
    this.#activated = performance.now();
  }
  /** Use the press for something that it allows only once, such as a new window. */
  takeActivation(): boolean {
    const { isActivated } = this;
    this.#activated = -Infinity;
    return isActivated;
  }
  /** The player moved, pressed or lifted the pointer. */
  pointerInput(kind: (typeof pointerKinds)[number], fields: PointerFields): void {
    const { clientX: x, clientY: y, button, buttons } = fields;
    // As in browsers, a finger can still start to scroll, so only its end counts.
    if (kind === ((fields.pointerType ?? "mouse") === "mouse" ? "down" : "up")) this.activate();
    if (this.pointerLockElement) {
      const names = kind === "down" || kind === "up" ? ["pointer" + kind, "mouse" + kind] : [];
      if (kind === "move") names.push("pointermove", "mousemove");
      if (kind === "up" && button !== 2) names.push(button === 0 ? "click" : "auxclick");
      return this.#sendLocked(names, fields);
    }
    this.#at = { x, y };
    if (this.#drag.pointer(kind, fields)) {
      this.#pressed = undefined;
      return;
    }
    if (this.#list && !this.#list.select.isConnected) this.#closeList();
    if (this.#list) {
      const inside = this.#list.pointer(kind, x, y);
      // Blitz scrolls what is under the pointer.
      if (!this.#pressed && !(inside && kind === "move")) return;
    }
    // As in browsers, a slider moves before the page hears of the pointer.
    if (kind === "move" && this.#sliding) this.#slideTo({ x, y });
    if (kind === "cancel") this.#sliding = undefined;
    // A slider keeps the pointer until it lifts, so Blitz sees it stay on the slider.
    const at = this.#pressed ?? { x, y };
    if (kind === "down") {
      const last = this.#clicks;
      const now = performance.now();
      const again = now - last.time < 500 && Math.hypot(x - last.x, y - last.y) < 4;
      this.#clicks = { count: again ? last.count + 1 : 1, time: now, x, y };
    }
    this.#drive({ isPrimary: true, ...fields }, () =>
      native.dom_pointer(
        this.pointer,
        pointerKinds.indexOf(kind),
        at.x,
        at.y,
        Math.max(0, button),
        buttons,
        modifierBits(fields),
        performance.now(),
      ),
    );
    if (kind === "up") this.#letGo();
    if (kind === "up" || kind === "cancel") this.#pressed = undefined;
    if (kind === "move") this.#drag.moved(fields);
  }
  /** What the player drags over the page. */
  transfer: DataTransfer | undefined;
  readonly #drag = new ElementDrag(this);
  /** The pointer now drags something, so the page loses it. */
  cancelPointer(at: { clientX: number; clientY: number }): void {
    this.pointerInput("cancel", { ...at, button: 0, buttons: 0 });
  }
  sendDrag(source: DomElement, type: string, at: { clientX: number; clientY: number }, transfer?: DataTransfer): boolean {
    const outer = this.#input;
    const before = this.transfer;
    this.#input = { ...outer, ...at, button: 0, buttons: type === "dragend" ? 0 : 1 };
    this.transfer = transfer;
    try {
      return source.send(makeEvent(type, this.#fields(type, source, 0, "")));
    } finally {
      this.#input = outer;
      this.transfer = before;
    }
  }
  /** Move what is dragged, by the player or from outside with `files`. Returns what a drop did. */
  dragInput(
    kind: "over" | "leave" | "drop",
    fields: { clientX: number; clientY: number } & Modifiers,
    files?: readonly File[],
  ): DropEffect {
    const { clientX, clientY } = fields;
    const own = this.#drag.active || !files ? this.transfer : undefined;
    if (!own) this.transfer = DataTransfer.of(kind === "drop" ? files : undefined);
    const transfer = this.transfer!;
    transfer.effectChanged = (effect) =>
      void native.dom_drop_effect(this.pointer, dropEffects.indexOf(effect));
    let effect = 0;
    this.#drive({ button: 0, buttons: kind === "drop" ? 0 : 1, ...fields }, () => {
      const names = (files ?? []).map((file) => file.name + "\0").join("");
      effect = native.dom_drag(
        this.pointer,
        ["over", "leave", "drop"].indexOf(kind),
        clientX,
        clientY,
        modifierBits(fields),
        ...text(names),
        performance.now(),
      );
    });
    if (files) this.transfer = undefined;
    return dropEffects[effect]!;
  }
  /** Let the player choose the files of an input. */
  async chooseFiles(input: DomElement): Promise<void> {
    const choose = this.shell?.chooseFiles;
    if (!choose) return console.warn("The page wants files from the player, and this run has no file dialog");
    const folder = input.hasAttribute("webkitdirectory");
    const files = await choose({ types: typesOf(input.accept), many: Boolean(input.multiple), folder });
    const same = files.length === input.files!.length && files.every((file, at) => file.name === input.files![at]!.name);
    if (files.length && !same) this.#give(input, files);
    else input.send(new eventClasses.UIEvent("cancel", { bubbles: true }) as unknown as DomEvent);
  }
  #give(input: DomElement, files: readonly File[]): void {
    input.files = input.multiple ? files : files.slice(0, 1);
    this.#typed = { inputType: "", data: null };
    input.send(makeEvent("input"));
    input.send(makeEvent("change"));
  }
  /** The page lets a form go. In browsers, the answer replaces the page. */
  sendForm(form: DomElement, submitter: DomElement | null): void {
    if (this.dialogs.submitted(form, submitter) || !this.go) return;
    const { url, method } = addressOf(form, submitter);
    if (method === "post") console.warn("The app has one page, and cannot send a form with POST. Use fetch.");
    else this.go(url);
  }
  /** Go to the address of a form, or of a link in an `<iframe>`. */
  go?: (url: string) => void;
  /** The title that the page has set since the last call. */
  takeTitle(): string | null {
    return this.read((len) => native.dom_title(this.pointer, len));
  }
  /** The window got or lost the keyboard. The focused element stays, but hears of it. */
  windowFocused(on: boolean): void {
    if (this.focused === on) return;
    this.focused = on;
    if (!on) {
      void this.lockPointer(null);
      this.#drag.end({ clientX: this.#at.x, clientY: this.#at.y }, false);
    }
    this.#drive({}, () => native.dom_window_focus(this.pointer, on, performance.now()));
    const held = this.#focused;
    for (const type of on ? ["focus", "focusin"] : ["blur", "focusout"]) held?.send(makeEvent(type));
  }
  /** A media query as CSS writes it, and whether it matches. */
  media(query: string): [string, boolean] {
    const matches = new Uint32Array(1);
    const css = this.read((len) => native.dom_media(this.pointer, ...text(query), matches, len));
    return [css ?? "", matches[0] === 1];
  }
  supportsCss(condition: string): boolean {
    return native.dom_css_supports(this.pointer, ...text(condition));
  }
  /** Returns 0, or the place of the reason in `RegisterCustomPropertyResult`. */
  registerProperty(name: string, syntax: string, inherits: boolean, initial?: string): number {
    const value = text(initial ?? "");
    return native.dom_register_property(
      this.pointer, ...text(name), ...text(syntax), inherits, ...value, initial !== undefined,
    );
  }
  parseMatrix(value: string): { values: number[]; is2D: boolean } | undefined {
    const out = new Float64Array(16);
    const kind = native.dom_matrix(this.pointer, ...text(value), out);
    return kind ? { values: [...out], is2D: kind === 2 } : undefined;
  }
  wheelInput(fields: WheelFields): void {
    const { clientX, clientY, deltaX, deltaY } = fields;
    if (this.pointerLockElement) return this.#sendLocked(["wheel"], fields);
    const under = this.#list && this.elementFromPoint(clientX, clientY);
    if (this.#list && !(under && this.#list.has(under))) return;
    const [bits, now] = [modifierBits(fields), performance.now()];
    this.#drive(fields, () =>
      native.dom_wheel(this.pointer, clientX, clientY, deltaX, deltaY, bits, now),
    );
  }
  /** `typed` is the text that the system gave for the key, when it gave any. */
  keyInput(down: boolean, fields: KeyFields, typed = ""): void {
    const { key, code, repeat } = fields;
    if (down && key !== "Escape") this.activate();
    // As in browsers, Escape is for the window first.
    if (down && key === "Escape" && (this.pointerLockElement || this.fullscreenElement)) {
      void this.lockPointer(null);
      void this.showFullscreen(null);
      return;
    }
    if (down && this.#list?.select.isConnected) return this.#list.key(key);
    const [bits, now] = [modifierBits(fields), performance.now()];
    this.#drive(fields, () =>
      native.dom_key(this.pointer, ...text(key), ...text(code), ...text(typed), bits, down, repeat, now),
    );
  }
  /** Text from the clipboard, or from an input method. */
  textInput(value: string, paste = false): void {
    // Blitz ends a composition with empty text, and then takes the final text.
    if (this.#composing && !paste) this.composeInput("", [-1, -1]);
    this.#ending = false;
    this.#drive({}, () =>
      native.dom_text(this.pointer, ...text(value), paste, performance.now()),
    );
  }
  /** Whether the player can type in the focused element. */
  get typing(): boolean {
    return native.dom_typing(this.pointer);
  }
  get wantsPaste(): boolean {
    return native.dom_wants_paste(this.pointer);
  }
  /** Show the text that an input method composes, with the caret in it, in characters. */
  composeInput(value: string, [start, end]: readonly [number, number]): void {
    const bytes = (count: number) =>
      count < 0 ? -1 : encoder.encode([...value].slice(0, count).join("")).length;
    this.#ending = value === "" && this.#composing;
    this.#composing = value !== "";
    this.#previewing = true;
    try {
      this.#drive({}, () =>
        native.dom_compose(this.pointer, ...text(value), bytes(start), bytes(end), performance.now()),
      );
    } finally {
      this.#previewing = false;
    }
  }
  #composing = false;
  /** The composition is empty. The final text follows, or the player gave up. */
  #ending = false;
  #previewing = false;
  /** Blitz shows what is composed, and tells the page only of the final text. */
  #previewed(target: DomElement, data: string): void {
    const typed = { inputType: "insertCompositionText", data, isComposing: true };
    target.send(makeEvent("beforeinput", typed));
    target.send(makeEvent("input", typed));
  }
  #endComposition(): void {
    if (!this.#ending) return;
    this.#ending = false;
    const target = this.#focused;
    if (target) {
      target.send(makeEvent("compositionupdate", { data: "" }));
      this.#previewed(target, "");
    }
    this.#drive({}, () => native.dom_compose(this.pointer, ...text(""), -2, -2, performance.now()));
  }
  /** What the page put into its `copy` or `cut` event. */
  #clipboard?: DataTransfer;
  #copied: string | undefined;
  /** The text that the player copied since the last call. */
  takeCopied(): string | null {
    const copied = this.#copied;
    this.#copied = undefined;
    if (copied) return copied;
    return this.read((len) => native.dom_copied(this.pointer, len));
  }
  clickFromScript(target: DomElement, event: DomEvent): void {
    this.#made = { target, event };
    this.#drive({}, () => native.dom_click(this.pointer, target.handle, performance.now()));
  }
  /** An element that leaves the page loses the focus first. */
  leaves(node: DomNode, itself = true): void {
    const held = this.#focused;
    if (held && (itself || held !== node) && node.contains(held)) this.setFocus(null);
  }
  /** Send the events that scrolling, layout and animations queued. */
  flush(): void {
    this.#endComposition();
    // As in browsers, an element that is hidden or disabled loses the focus with
    // the next frame. Its keys would still work otherwise.
    const held = this.#focused;
    if (held && (held.disabled || this.dialogs.blocks(held) || !native.dom_visible(this.pointer, held.handle, 1))) {
      this.setFocus(null);
      // Blitz has already dropped the focus of a disabled element, without an event.
      if (this.#focused === held) {
        this.#focused = undefined;
        held.send(makeEvent("blur"));
        held.send(makeEvent("focusout"));
      }
    }
    if (this.#toggles.size) this.#sendToggles();
    this.dialogs.flush();
    this.animations.flush();
    if (this.pointerLockElement?.isConnected === false) void this.lockPointer(null);
    if (this.fullscreenElement?.isConnected === false) void this.showFullscreen(null);
    this.#drive({}, () => native.dom_flush(this.pointer));
    const link = this.go && this.read((len) => native.dom_navigation(this.pointer, len));
    if (link) this.go!(link);
  }
  get activeElement(): DomElement {
    const focused = this.wrap(native.dom_focused(this.pointer)) as DomElement | null;
    return focused?.isFocusable && focused.isConnected ? focused : this.body;
  }
  setFocus(next: DomElement | null): void {
    this.#drive({}, () => native.dom_focus(this.pointer, next?.handle ?? 0));
  }
  /** The wrappers of the page's own tree. */
  readonly kin: Kin;
  /** The nodes in this one that have a wrapper, and itself. */
  held(node: DomNode): DomNode[] {
    return this.handles((out, capacity) =>
      native.dom_held(this.pointer, node.handle, out, capacity),
    );
  }
  /** A detached canvas may enter the document as part of a larger subtree. */
  readonly onConnect = new WeakMap<DomNode, () => void>();
  /** Put a node that can be in another tree now with the wrappers of that tree. */
  settle(node: DomNode, whole = false): void {
    const root = this.wrap(native.dom_root(this.pointer, node.handle)) ?? node;
    if (root.kin?.root !== root) new Kin(root).take(root);
    else if (node.kin === root.kin) return;
    for (const each of whole ? this.held(node) : [node]) {
      root.kin.take(each);
      if (whole && root === this.root) this.onConnect.get(each)?.();
    }
  }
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
  get visibilityState() {
    return this.hidden ? "hidden" : "visible";
  }
  hidden = false;
  /** Whether the window has the keyboard. */
  focused = true;
  readonly readyState = "complete";
  hasFocus = () => this.focused;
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
  readonly contentType = "text/html";
  readonly currentScript = null;
  readonly doctype = { name: "html", publicId: "", systemId: "", nodeType: 10, nodeName: "html" };
  get styleSheets(): CssSheet[] & { item(index: number): CssSheet | null } {
    const elements = this.query("style, link[rel~=stylesheet]");
    const sheets = elements.flatMap((element) => element.sheet ?? []);
    return Object.assign(sheets, { item: (index: number) => sheets[index] ?? null });
  }
  /** The sheets that a script made with `new CSSStyleSheet()`. */
  readonly adopted = new AdoptedSheets(this);
  get adoptedStyleSheets(): CssSheet[] {
    return this.adopted.list;
  }
  set adoptedStyleSheets(sheets: Iterable<CssSheet>) {
    this.adopted.list = sheets;
  }
  readonly #properties = new Map<string, boolean>();
  knowsProperty(name: string): boolean {
    let known = this.#properties.get(name);
    if (known === undefined)
      this.#properties.set(name, (known = native.dom_css_known(this.pointer, ...text(name))));
    return known;
  }
  /** The declarations of an element's own style, or of the rule at a path in its sheet. */
  style(owner: DomElement, path: number[], action: StyleAction, name = "", value = ""): string | null {
    return this.read((length) =>
      native.dom_style(
        this.pointer, owner.handle, ...places(path), styleActions.indexOf(action),
        ...text(name), ...text(value), length,
      ),
    );
  }
  sheet(owner: DomElement, path: number[], action: SheetAction, css = "", index = 0): string | null {
    return this.read((length) =>
      native.dom_sheet(
        this.pointer, owner.handle, ...places(path), sheetActions.indexOf(action),
        ...text(css), index, length,
      ),
    );
  }
  get children(): DomNode[] {
    return this.adopted.visible(this.root.children);
  }
  get childNodes(): DomNode[] {
    return this.adopted.visible(this.root.childNodes);
  }
  get firstElementChild(): DomNode | null {
    return this.root.firstElementChild;
  }
  get location() {
    return location;
  }
  get domain() {
    return location.hostname;
  }
  get dir() {
    return (this.documentElement as DomElement & { dir: string }).dir;
  }
  set dir(value: string) {
    this.documentElement.setAttribute("dir", value);
  }
  createTreeWalker = (root: DomNode | DomDocument, show?: number, filter?: never) =>
    new TreeWalker(root instanceof DomDocument ? root.root : root, show, filter);
  createNodeIterator = (root: DomNode | DomDocument, show?: number, filter?: never) =>
    new NodeIterator(root instanceof DomDocument ? root.root : root, show, filter);
  get baseURI() {
    return webPage() ?? (this.baseUrl || location.href);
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
    this.height = pixelHeight / scale;
    this.width = pixelWidth / scale;
    const pointer = asPointer(
      native.dom_new(...text(html), ...text(baseUrl), pixelWidth, pixelHeight, scale),
    );
    if (!pointer) throw new Error("Blitz could not create the document");
    this.pointer = pointer;
    native.dom_listen(pointer, this.#listener.ptr);
    let top = this.documentElement as DomNode;
    while (top.parentNode) top = top.parentNode;
    this.root = top;
    this.kin = top.kin;
  }

  wrap(handle: number): DomNode | null {
    if (!handle) return null;
    const existing = this.#wrappers.get(handle)?.deref();
    if (existing) return existing;
    const tag = this.read((len) => native.dom_tag(this.pointer, handle, len));
    const node = !tag
      ? new DomText(this, handle)
      : tag === "#comment"
        ? new DomComment(this, handle)
        : this.#create(this, handle, tag);
    this.#wrappers.set(handle, new WeakRef(node));
    this.#released.register(node, handle);
    this.settle(node);
    if (tag === "dialog") supportDialog(node as DomElement, this.dialogs);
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
    const nodes = new NodeList();
    for (let i = 0; i < count; i++) nodes.push(this.wrap(out[i]!)!);
    return nodes;
  }

  createElement = (tag: string): DomElement =>
    this.wrap(native.dom_create_element(this.pointer, ...text(tag.toLowerCase()))) as DomElement;
  createElementNS = (_: string | null, tag: string): DomElement => this.createElement(tag);
  createDocumentFragment = (): DomFragment => {
    const handle = native.dom_create_element(this.pointer, ...text("div"));
    const node = new DomFragment(this, handle);
    this.#wrappers.set(handle, new WeakRef(node));
    this.#released.register(node, handle);
    this.settle(node);
    return node;
  };
  createTextNode = (data: string): DomText =>
    this.wrap(native.dom_create_text(this.pointer, ...text(data))) as DomText;
  createComment = (data: string): DomComment =>
    this.wrap(native.dom_create_comment(this.pointer, ...text(data))) as DomComment;
  importNode = (node: DomNode, deep = false): DomNode => node.cloneNode(deep);
  adoptNode = <T extends DomNode>(node: T): T => {
    node.remove();
    return node;
  };
  /** The old way to make an event. */
  createEvent = (_: string) => {
    const init = (type: string, bubbles = false, cancelable = false, detail: unknown = null) => {
      const made = new CustomEvent(type, { bubbles, cancelable, detail });
      Object.defineProperties(event, {
        type: { value: made.type },
        bubbles: { value: made.bubbles },
        cancelable: { value: made.cancelable },
        detail: { value: detail },
      });
    };
    const event = Object.assign(new Event(""), { initEvent: init, initCustomEvent: init });
    return event;
  };
  readonly nodeType = 9;
  readonly nodeName = "#document";
  readonly characterSet = "UTF-8";
  readonly compatMode = "CSS1Compat";
  readonly referrer = "";
  /** What the page asks of the window, when there is one. */
  /** Goes where a link leads. */
  follow?: (link: DomElement) => void;
  shell?: {
    setFullscreen(on: boolean): void;
    lockPointer(on: boolean): void;
    chooseFiles?(wanted: { types: string[]; many: boolean; folder: boolean }): Promise<File[]>;
  };
  readonly fullscreenEnabled = true;
  fullscreenElement: DomElement | null = null;
  pointerLockElement: DomElement | null = null;
  #lockedAt = { x: 0, y: 0 };
  /** Send an event of the document itself. */
  notify(type: string, bubbles = true): void {
    const event = makeEvent(type) as DomEvent;
    if (!bubbles) event.cancelBubble = true;
    Object.defineProperty(event, "target", { value: this, configurable: true });
    this.bubble(event);
  }
  async showFullscreen(element: DomElement | null): Promise<void> {
    const before = this.fullscreenElement;
    if (before === element) return;
    this.shell?.setFullscreen(!!element);
    before?.removeAttribute("hylo-fullscreen");
    element?.setAttribute("hylo-fullscreen", "");
    this.fullscreenElement = element;
    // The page's code runs on before it hears of the change.
    await Promise.resolve();
    (element ?? before)!.send(makeEvent("fullscreenchange"));
  }
  exitFullscreen = async (): Promise<void> => {
    if (!this.fullscreenElement) throw new TypeError("Document not active");
    await this.showFullscreen(null);
  };
  async lockPointer(element: DomElement | null): Promise<void> {
    if (this.pointerLockElement === element) return;
    if (!this.pointerLockElement) this.#lockedAt = { x: this.#at.x, y: this.#at.y };
    this.shell?.lockPointer(!!element);
    this.pointerLockElement = element;
    await Promise.resolve();
    this.notify("pointerlockchange");
  }
  exitPointerLock = (): void => void this.lockPointer(null);
  /** A locked pointer has no place, so its events go to one element. */
  #sendLocked(types: string[], fields: object): void {
    const target = this.pointerLockElement!;
    const { x: clientX, y: clientY } = this.#lockedAt;
    this.#drive({ isPrimary: true, ...fields, clientX, clientY }, () => {
      for (const type of types) target.send(makeEvent(type, this.#fields(type, target, 0, "")));
    });
  }
  /** Where the pointer was last. */
  #at = { x: 0, y: 0 };
  /** The CSS name of the pointer's shape, and a line for each of its images. */
  get cursor(): string {
    return this.read((len) => native.dom_cursor(this.pointer, len)) ?? "default";
  }
  /** The pointer left the window. A pressed one stays with the page. */
  pointerLeft(): void {
    if (this.#pressed || this.pointerLockElement) return;
    this.#drive({ clientX: this.#at.x, clientY: this.#at.y, button: 0, buttons: 0, isPrimary: true }, () =>
      native.dom_pointer(this.pointer, 0, -1, -1, 0, 0, 0, performance.now()),
    );
  }
  get URL() {
    return this.baseURI;
  }
  get documentURI() {
    return this.baseURI;
  }
  get scrollingElement() {
    return this.documentElement;
  }
  get forms() {
    return this.query("form");
  }
  get images() {
    return this.query("img");
  }
  get links() {
    return this.query("a[href]");
  }
  get scripts() {
    return this.query("script");
  }
  getElementsByName = (name: string) =>
    this.query(`[name="${name.replace(/["\\]/g, "\\$&")}"]`);
  contains(node: DomNode | null): boolean {
    return !!node?.isConnected;
  }
  computed(element: DomElement, name: string): string {
    this.animations.apply();
    return this.read((len) => native.dom_computed(this.pointer, element.handle, ...text(name), len)) ?? "";
  }
  query(selector: string, scope = 0): DomElement[] {
    const found = this.handles((out, capacity) =>
      native.dom_query(this.pointer, scope, ...text(matchStates(selector)), out, capacity),
    ) as DomElement[];
    return this.adopted.visible(found);
  }
  first(selector: string, scope = 0): DomElement | null {
    const handle = native.dom_query_first(this.pointer, scope, ...text(matchStates(selector)));
    if (handle === 2 ** 32 - 1) throw new SyntaxError("Invalid selector");
    const found = this.wrap(handle) as DomElement | null;
    // The elements of adopted sheets are the last ones, so nothing is after them.
    return found && (this.adopted.visible([found])[0] ?? null);
  }
  querySelector = (selector: string) => this.first(selector);
  querySelectorAll = (selector: string) => this.query(selector);
  getElementById = (id: string) =>
    this.wrap(native.dom_by_id(this.pointer, ...text(id))) as DomElement | null;
  getElementsByTagName = (tag: string) => this.query(tag);
  get documentElement() {
    return this.querySelector("html")!;
  }
  get head() {
    return this.#part("head");
  }
  get body() {
    return this.#part("body");
  }
  #part(name: string): DomElement {
    const parts = this.documentElement.children as DomElement[];
    return parts.find(({ localName }) => localName === name)!;
  }

  elementsFromPoint = (x: number, y: number): DomElement[] => {
    const found = this.handles((out, capacity) =>
      native.dom_hits(this.pointer, x, y, out, capacity),
    ) as DomElement[];
    const elements = found.map((element) => this.dialogs.behind(element));
    return elements.filter((element, i) => elements.indexOf(element) === i);
  };
  elementFromPoint = (x: number, y: number): DomElement | null => {
    const element = this.wrap(native.dom_hit(this.pointer, x, y)) as DomElement | null;
    return element && this.dialogs.behind(element);
  };

  readonly #selection = new Selection(this);
  getSelection = (): Selection => this.#selection;
  createRange = (): Range => new Range(this);
  /** Have Blitz select the text between two places in texts, or nothing. */
  select(points: Point[]): void {
    const [from, to] = points;
    native.dom_select_text(
      this.pointer,
      from?.node.handle ?? 0,
      from?.offset ?? 0,
      to?.node.handle ?? 0,
      to?.offset ?? 0,
    );
  }
  /** Where the text that Blitz selects starts and ends, in the player's direction. */
  selected(): Point[] {
    const out = new Uint32Array(4);
    if (!native.dom_selected_text(this.pointer, out)) return [];
    return [
      { node: this.wrap(out[0]!)!, offset: out[1]! },
      { node: this.wrap(out[2]!)!, offset: out[3]! },
    ];
  }
  /** The boxes of a part of a text, one for each line. */
  textRects(text: DomText, start: number, end: number): DOMRect[] {
    return this.rects(text.parentNode as DomElement, (out, capacity) =>
      native.dom_text_rects(this.pointer, text.handle, start, end, out, capacity),
    );
  }
  /** The boxes that `read` writes, with the transforms of the element that they are in. */
  rects(
    element: DomElement,
    read: (out: Float64Array, capacity: number) => number | bigint,
  ): DOMRect[] {
    let out = new Float64Array(4 * 16);
    let count = Number(read(out, out.length / 4));
    if (count * 4 > out.length) {
      out = new Float64Array(count * 4);
      count = Number(read(out, count));
    }
    const { matrix } = element.place();
    return Array.from({ length: count }, (_, i) => {
      const [x = 0, y = 0, width = 0, height = 0] = out.subarray(i * 4, i * 4 + 4);
      const rect = around({ x, y, width, height }, matrix);
      return new DOMRect(rect.x, rect.y, rect.width, rect.height);
    });
  }
  caretPositionFromPoint = (x: number, y: number) => {
    const out = new Uint32Array(2);
    if (!native.dom_text_at(this.pointer, x, y, out)) return null;
    const [offsetNode, offset] = [this.wrap(out[0]!)!, out[1]!];
    return {
      offsetNode,
      offset,
      getClientRect: () => this.textRects(offsetNode as DomText, offset, offset)[0] ?? null,
    };
  };
  caretRangeFromPoint = (x: number, y: number): Range | null => {
    const at = this.caretPositionFromPoint(x, y);
    if (!at) return null;
    const range = this.createRange();
    range.setStart(at.offsetNode, at.offset);
    range.collapse(true);
    return range;
  };

  /** The part of the canvas that its picture covers. Its own background shows beside it. */
  hole(area?: { left: number; top: number; right: number; bottom: number }) {
    const { left, top, right, bottom } = area ?? { left: 0, top: 0, right: -1, bottom: -1 };
    native.dom_hole(this.pointer, left, top, right, bottom);
  }
  /** Present this canvas's pixels underneath the document. */
  cutout(element: DomElement) {
    this.#cutouts.add(new WeakRef(element));
    native.dom_cutout(this.pointer, element.handle);
  }
  /** Weak, as a page can drop a canvas. One that it can still insert keeps its wrapper, see `Kin`. */
  readonly #cutouts = new Set<WeakRef<DomElement>>();
  /** Blitz forgets what a canvas shows when a script moves it. */
  keepCutouts(inserted: DomNode): void {
    for (const cutout of this.#cutouts) {
      const canvas = cutout.deref();
      if (!canvas) this.#cutouts.delete(cutout);
      else if (canvas === inserted || inserted.contains(canvas)) native.dom_cutout(this.pointer, canvas.handle);
    }
  }
  readonly mediaQueries = new MediaQueries(this);
  /** Whether the system prefers dark colors. */
  dark = false;
  resize(pixelWidth: number, pixelHeight: number, scale: number) {
    this.height = pixelHeight / scale;
    this.width = pixelWidth / scale;
    this.#closeList();
    native.dom_resize(this.pointer, pixelWidth, pixelHeight, scale, this.dark);
    this.mediaQueries.check();
  }
  // Remember absence only. Text updates, attributes and removals cannot create
  // a meter or select. Inserting a subtree or parsing HTML can introduce either.
  #checkControls = true;
  controlsInserted(): void {
    this.#checkControls = true;
  }
  /** Record a candidate scene without delivering downloads or running page code.
   * Always validate with paint() at the same frame time before consuming layers. */
  preparePaint(time: number): number {
    return native.dom_paint(this.pointer, time);
  }
  /**
   * Paint the document. Returns its number of layers, or 0 when all of their
   * pixels are current. A layer starts at an element with a `backdrop-filter`, when
   * something of the page is behind it.
   */
  paint(time: number): number {
    if (this.#checkControls) this.#checkControls = markControls(this);
    const layers = native.dom_paint(this.pointer, time);
    for (;;) {
      const url = this.read((len) => native.dom_download(this.pointer, this.#download, len));
      if (!url) return layers;
      void this.#deliver(this.#download[0]!, url);
    }
  }
  /** Get an image or a font that is not in the app, for Blitz. */
  async #deliver(id: number, url: string): Promise<void> {
    let bytes: Uint8Array | undefined;
    try {
      bytes = await this.download(url);
    } catch (error) {
      console.warn(`${url.slice(0, 200)} failed to load:`, error);
    }
    if (this.#closed) return;
    const { length = 0 } = bytes ?? {};
    native.dom_downloaded(this.pointer, id, length ? bytes! : new Uint8Array(1), length);
  }
  /** The number of the last one that Blitz asked for. */
  readonly #download = new Uint32Array(1);
  /** The build's `preload` option put these into the app: the name of the file for an address. */
  #preloaded?: Promise<Record<string, string>>;
  #ownFile = (name: string) => fetch(new URL("hylo-fonts/" + name, this.baseUrl || location.href));
  async #listPreloaded(): Promise<Record<string, string>> {
    // A dev server has none.
    if (!this.baseUrl.startsWith("file:")) return {};
    try {
      return (await (await this.#ownFile("preload.json")).json()) as Record<string, string>;
    } catch {
      return {};
    }
  }
  #fromNetwork(url: string): Promise<Uint8Array<ArrayBuffer>> {
    return this.files.load(
      url,
      (headers) => fetch(url, { headers }),
      ({ headers }, bytes) => {
        // Some servers call every file a page, so the first byte has to agree: `<`.
        if (bytes[0] === 60 && /^text\/html\b/i.test(headers.get("content-type") ?? ""))
          throw new Error(`${url} is a page`);
      },
    );
  }
  /** What the page got from the network before. */
  files = new FileCache();
  readonly #downloads = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
  /** An image element and Blitz ask for the same file, a frame apart or later. */
  download(url: string): Promise<Uint8Array<ArrayBuffer>> {
    const known = this.#downloads.get(url);
    if (known) return known;
    const load = async () => {
      const own = (await (this.#preloaded ??= this.#listPreloaded()))[url];
      if (own) return (await this.#ownFile(own)).arrayBuffer();
      return this.#fromNetwork(url);
    };
    const file = load().then((bytes) => new Uint8Array(bytes));
    this.#downloads.set(url, file);
    const forget = () => void this.#downloads.delete(url);
    file.then(() => {
      // In Bun, the program does not wait for it.
      const timer = setTimeout(forget, 5000) as unknown as { unref?(): void };
      timer.unref?.();
    }, forget);
    return file;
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
  /**
   * The parts of the page that a layer can draw to, four numbers for each: left, top,
   * right and bottom in device pixels. They do not overlap. A layer without any is
   * only its backdrop.
   */
  layerAreas(index: number): Uint16Array<ArrayBuffer> {
    const count = native.dom_layer_areas(this.pointer, index, this.#areas, this.#areas.length / 4);
    return this.#areas.slice(0, count * 4);
  }
  readonly #areas = new Uint16Array(1024 * 4);
  /**
   * Write a layer's premultiplied RGBA to `target` if the layer changed.
   * Keep one target per layer and leave its pixels intact between calls.
   * A texture with COPY_DST permits updates to only the changed rows.
   */
  layer(
    index: number,
    target?: Uint8Array | { readonly handle: Pointer },
  ): { changed: boolean; backdrop?: Backdrop } {
    const values = new Float32Array(40);
    target ??= noPixels;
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
    this.#listener.close();
    // A timer or a promise of the page can still ask, and would read freed memory.
    Object.defineProperty(this, "pointer", {
      get() {
        throw new DOMException("The page has ended", "InvalidStateError");
      },
    });
  }
}
