// `document.styleSheets` and their rules, over the style engine. Libraries add rules one at
// a time, so a change goes to the engine's own rules, and no sheet is read again.
import { matchStates } from "../dom-composition/states.mjs";
import type { DomDocument, DomElement, DomNode } from "./dom.ts";
import { styleDeclaration } from "./style-declaration.ts";

export const sheetActions = [
  "count", "info", "insert", "delete", "selector", "isOff", "turnOff",
] as const;
export type SheetAction = (typeof sheetActions)[number];
type Rules = CssRule[] & { item(index: number): CssRule | null };
type Holder = CssSheet | CssRule;

const ruleTypes = [
  "Style", "Import", "Media", "FontFace", "Keyframes", "Keyframe", "Page", "Namespace", "Supports",
  "Container", "LayerBlock", "LayerStatement", "Property", "Scope", "StartingStyle", "CounterStyle",
] as const;

/** The rules of a sheet, or those in a rule. */
class RuleList {
  readonly holder: Holder;
  #rules?: Rules;
  constructor(holder: Holder) {
    this.holder = holder;
  }
  /** The sheet has other rules now. */
  reset(): void {
    this.#rules = undefined;
  }
  get all(): Rules {
    if (this.#rules) return this.#rules;
    const { holder } = this;
    const count = Number(holder.sheet.ask("count", holder.path) ?? 0);
    return (this.#rules = Object.assign(
      Array.from({ length: count }, (_, at) => this.#rule(at)),
      { item: (index: number) => this.all[index] ?? null },
    ));
  }
  #rule(at: number): CssRule {
    const { holder } = this;
    const info = holder.sheet.ask("info", [...holder.path, at])!.split("\x1f");
    const type = classes[info[0]!] ?? CssRule;
    return new type(holder, info);
  }
  insert(css: string, index: number): number {
    const { holder } = this;
    if (!(index >= 0 && index <= this.all.length))
      throw new DOMException(`There is no place ${index} for a rule`, "IndexSizeError");
    const failed = holder.sheet.ask("insert", holder.path, matchRule(css), index);
    if (failed) throw new DOMException(`Failed to parse the rule '${css}'`, failed);
    this.all.splice(index, 0, this.#rule(index));
    return index;
  }
  remove(index: number): void {
    const { holder } = this;
    const rule = this.all[index];
    if (!rule) throw new DOMException(`There is no rule ${index}`, "IndexSizeError");
    rule.leave();
    const failed = holder.sheet.ask("delete", holder.path, "", index);
    if (failed) throw new DOMException(`The rule ${index} cannot go`, failed);
    this.all.splice(index, 1);
  }
}

/** Selectors with states that the engine leaves to us, as in the page's own style sheets. */
const matchRule = (css: string) =>
  css.replace(/[^{};]+(?=\{)/g, (selector) =>
    /^\s*@/.test(selector) ? selector : matchStates(selector),
  );

class CssRule {
  readonly type: number;
  readonly #holder: Holder;
  readonly #list?: RuleList;
  readonly #hasStyle: boolean;
  #style?: Record<string, unknown>;
  /** The text of a rule that left its sheet. */
  #left?: string;
  constructor(holder: Holder, [, type, hasRules, hasStyle]: string[]) {
    this.#holder = holder;
    // The newer types have no number.
    this.type = Number(type) > 15 ? 0 : Number(type);
    this.#hasStyle = hasStyle === "1";
    if (hasRules === "1") this.#list = new RuleList(this);
  }
  get sheet(): CssSheet {
    return this.#holder.sheet;
  }
  get path(): number[] {
    return [...this.#holder.path, this.#holder.rulesOf().indexOf(this)];
  }
  rulesOf(): Rules {
    return this.#list!.all;
  }
  leave(): void {
    this.#left = this.cssText;
  }
  get parentStyleSheet(): CssSheet | null {
    return this.#left === undefined ? this.sheet : null;
  }
  get parentRule(): CssRule | null {
    return this.#left === undefined && this.#holder instanceof CssRule ? this.#holder : null;
  }
  get cssText(): string {
    return this.#left ?? this.sheet.ask("info", this.path)?.split("\x1f")[4] ?? "";
  }
  /** `selectorText`, `conditionText`, `name` and others, by the type of the rule. */
  attribute(name: string): string | undefined {
    if (this.#left !== undefined) return undefined;
    const parts = this.sheet.ask("info", this.path)?.split("\x1f") ?? [];
    for (let at = 5; at < parts.length; at += 2) if (parts[at] === name) return parts[at + 1];
    return undefined;
  }
  get selectorText(): string | undefined {
    return this.attribute("selectorText");
  }
  set selectorText(value: string) {
    if (this.#left === undefined) this.sheet.ask("selector", this.path, matchStates(String(value)));
  }
  get cssRules(): Rules | undefined {
    return this.#list?.all;
  }
  get style(): Record<string, unknown> | undefined {
    if (!this.#hasStyle) return undefined;
    const { document } = this.sheet;
    return (this.#style ??= styleDeclaration(
      (action, name, value) =>
        this.#left === undefined
          ? document.style(this.sheet.element, this.path, action, name, value)
          : null,
      (name) => document.knowsProperty(name),
      this,
    ));
  }
  set style(css: unknown) {
    if (this.style) this.style.cssText = css;
  }
  insertRule(css: string, index = 0): number {
    if (!this.#list) throw new DOMException("The rule has no rules", "HierarchyRequestError");
    return this.#list.insert(css, index);
  }
  deleteRule(index: number | string): void {
    const at = typeof index === "string" ? this.#keyframe(index) : index;
    if (at >= 0) this.#list?.remove(at);
  }
  appendRule(css: string): void {
    this.#list?.insert(css, this.#list.all.length);
  }
  findRule(key: string): CssRule | null {
    return this.#list?.all[this.#keyframe(key)] ?? null;
  }
  #keyframe(key: string): number {
    const place = (text: string) => text.trim().replace(/^from$/i, "0%").replace(/^to$/i, "100%");
    return this.rulesOf().findLastIndex((rule) => place(rule.keyText) === place(key));
  }
  get keyText(): string {
    return this.cssText.split("{")[0]!.trim();
  }
}
for (const name of ["conditionText", "name", "href", "nameList", "syntax", "inherits", "initialValue"])
  Object.defineProperty(CssRule.prototype, name, {
    configurable: true,
    get(this: CssRule) {
      const value = this.attribute(name);
      if (value === undefined) return undefined;
      return name === "nameList" ? value.split(", ") : name === "inherits" ? value === "true" : value;
    },
  });
Object.defineProperty(CssRule.prototype, "media", {
  configurable: true,
  get(this: CssRule) {
    const mediaText = this.attribute("media") ?? this.attribute("conditionText");
    return mediaText === undefined ? undefined : { mediaText, toString: () => mediaText };
  },
});

const classes: Record<string, typeof CssRule> = {};
for (const type of ruleTypes) {
  const name = `CSS${type}Rule`;
  classes[name] = { [name]: class extends CssRule {} }[name]!;
}

export class CssSheet {
  readonly type = "text/css";
  readonly parentStyleSheet = null;
  readonly ownerRule = null;
  readonly path: number[] = [];
  readonly #list = new RuleList(this);
  /** What the engine reads the sheet from. */
  readonly element: DomElement;
  readonly #constructed: boolean;
  /** Of a constructed sheet, also while no document has adopted it. */
  #off = false;
  /** A page makes one with the options. The sheet of a style or link element comes from `sheetOf`. */
  constructor(owner: DomElement | { media?: unknown; disabled?: boolean } = {}) {
    this.#constructed = !("ownerDocument" in owner);
    if ("ownerDocument" in owner) this.element = owner;
    else {
      const { adopted } = (globalThis as unknown as { document: DomDocument }).document;
      this.element = adopted.hold(this, String(owner.media ?? ""));
      this.#off = !!owner.disabled;
      this.refresh();
    }
  }
  static isConstructed(value: unknown): value is CssSheet {
    return value instanceof CssSheet && value.#constructed;
  }
  get ownerNode(): DomElement | null {
    return this.#constructed ? null : this.element;
  }
  /** Turns the engine's sheet on or off, as the page and the list of adopted sheets say. */
  refresh(): void {
    const { adopted } = this.document;
    this.ask("turnOff", [], "", this.#off || !adopted.has(this) ? 1 : 0);
  }
  /** Puts the element at the end of the page. The engine reads it again there. */
  moveTo(root: DomNode): void {
    this.element.textContent = Array.from(this.cssRules, (rule) => rule.cssText).join("\n");
    root.appendChild(this.element);
  }
  /** Replaces the rules. As in browsers, `@import` is left out. */
  replaceSync(css: string): void {
    if (!this.#constructed)
      throw new DOMException("The sheet is not from new CSSStyleSheet()", "NotAllowedError");
    this.element.textContent = matchRule(String(css).replace(/@import\b[^;]*;?/gi, ""));
    this.#list.reset();
    this.refresh();
  }
  async replace(css: string): Promise<this> {
    this.replaceSync(css);
    return this;
  }
  get sheet(): this {
    return this;
  }
  get document(): DomDocument {
    return this.element.ownerDocument;
  }
  ask(
    action: SheetAction,
    path: number[] = [],
    css = "",
    index = 0,
  ): string | null {
    return this.document.sheet(this.element, path, action, css, index);
  }
  rulesOf(): Rules {
    return this.#list.all;
  }
  get cssRules(): Rules {
    return this.#list.all;
  }
  get rules(): Rules {
    return this.#list.all;
  }
  get href(): string | null {
    return this.element.localName === "link" ? (this.element.getAttribute("href") ?? null) : null;
  }
  get title(): string | null {
    return this.element.getAttribute("title");
  }
  get media() {
    const mediaText = this.element.getAttribute("media") ?? "";
    return { mediaText, toString: () => mediaText };
  }
  get disabled(): boolean {
    return this.#constructed ? this.#off : this.ask("isOff") === "1";
  }
  set disabled(off: boolean) {
    this.#off = !!off;
    if (this.#constructed) this.refresh();
    else this.ask("turnOff", [], "", off ? 1 : 0);
  }
  insertRule(css: string, index = 0): number {
    return this.#list.insert(String(css), index);
  }
  deleteRule(index: number): void {
    this.#list.remove(index);
  }
  addRule(selector: string, css: string, index = this.cssRules.length): number {
    this.insertRule(`${selector}{${css}}`, index);
    return -1;
  }
  removeRule(index = 0): void {
    this.deleteRule(index);
  }
}

export const { isConstructed } = CssSheet;

/** `CSSStyleRule` and the others. */
export const sheetClasses: Record<string, unknown> = {
  CSSStyleSheet: CssSheet,
  StyleSheet: CssSheet,
  CSSRule: CssRule,
  CSSGroupingRule: CssRule,
  ...classes,
};

const sheets = new WeakMap<DomElement, { sheet: CssSheet; css: string }>();
/** The sheet of a style or link element. New text or a new address makes a new one. */
export function sheetOf(element: DomElement): CssSheet | null {
  const { ownerDocument: document } = element;
  if (!element.isConnected || document.sheet(element, [], "isOff") === null) return null;
  const css = element.localName === "link" ? element.getAttribute("href")! : element.textContent;
  const known = sheets.get(element);
  if (known?.css === css) return known.sheet;
  const sheet = new CssSheet(element);
  sheets.set(element, { sheet, css });
  return sheet;
}
