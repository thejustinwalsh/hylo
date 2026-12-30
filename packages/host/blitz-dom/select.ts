// The choice of a `<select>` and the list that it opens. Blitz knows neither.
// The `selected` attribute holds the choice; native-css.mjs shows it.
import { meterOf } from "./slider.ts";
import { getComputedStyle, type DomDocument, type DomElement } from "./dom.ts";

/** On a select in which the page chose nothing. */
const none = "hylo-none";
export const optionsOf = (select: DomElement): DomElement[] => select.querySelectorAll("option");
const isOff = (option: DomElement) =>
  option.disabled || Boolean((option.parentNode as DomElement | null)?.disabled);
export const textOf = (option: DomElement) => option.textContent.trim().replace(/\s+/g, " ");
const labelOf = (option: DomElement) => option.getAttribute("label") || textOf(option);

/** The option that a select shows. */
export function chosenOf(select: DomElement): DomElement | null {
  const chosen = select.querySelectorAll("option[selected]").at(-1);
  if (chosen || select.hasAttribute(none) || select.multiple) return chosen ?? null;
  return select.querySelector("option:not([disabled], optgroup[disabled] *)");
}
export function choiceOf(select: DomElement): number {
  const chosen = chosenOf(select);
  return chosen ? optionsOf(select).indexOf(chosen) : -1;
}
/** What the page's HTML chose in the selects that have changed. */
const firsts = new WeakMap<DomElement, DomElement | undefined>();
export function choose(select: DomElement, option: DomElement | null | undefined): void {
  if (!firsts.has(select))
    firsts.set(select, select.querySelectorAll("option[selected]").at(-1));
  for (const other of select.querySelectorAll("option[selected]"))
    if (other !== option) other.removeAttribute("selected");
  if (option && !option.hasAttribute("selected")) option.setAttribute("selected", "");
  if (select.hasAttribute(none) === Boolean(option)) select.toggleAttribute(none, !option);
}
export function resetChoice(select: DomElement): void {
  if (!firsts.has(select)) return;
  choose(select, firsts.get(select));
  // Without a choice of the page, the select shows its first option.
  select.removeAttribute(none);
}
/** Mark what CSS cannot tell: the options that closed selects show, and the levels of meters. */
export function markControls(document: DomDocument): boolean {
  const meters = document.query("meter");
  const selects = document.query("select");
  for (const meter of meters) {
    const { level } = meterOf(meter);
    if (level === 1) meter.removeAttribute("hylo-level");
    else if (meter.getAttribute("hylo-level") !== String(level)) meter.setAttribute("hylo-level", level);
  }
  for (const select of selects) {
    const chosen = chosenOf(select);
    const shown = select.querySelector("option[hylo-shown]");
    if (shown === chosen) continue;
    shown?.removeAttribute("hylo-shown");
    chosen?.setAttribute("hylo-shown", "");
  }
  return !!(meters.length || selects.length);
}

/** Browsers have this as a global constructor. */
export function newOption(
  document: DomDocument,
  text = "",
  value?: string,
  byDefault = false,
  selected = false,
): DomElement {
  const option = document.createElement("option");
  option.textContent = text;
  if (value !== undefined) option.setAttribute("value", value);
  option.toggleAttribute("selected", byDefault || selected);
  return option;
}

let typed = { text: "", time: 0 };
/** The option after a key, or undefined for a key that does not move the choice. */
export function optionAfter(select: DomElement, key: string, from: number): number | undefined {
  const options = optionsOf(select);
  const usable = options.flatMap((option, index) => (isOff(option) ? [] : [index]));
  if (!usable.length) return undefined;
  const next = usable.find((index) => index > from) ?? usable.at(-1)!;
  const previous = usable.findLast((index) => index < from) ?? usable[0]!;
  if (key === "ArrowDown") return next;
  if (key === "ArrowUp") return previous;
  if (key === "Home" || key === "PageUp") return usable[0];
  if (key === "End" || key === "PageDown") return usable.at(-1);
  if (key.length !== 1) return undefined;
  const now = performance.now();
  const more = now - typed.time < 1000 ? typed.text : "";
  if (key === " " && !more) return undefined;
  typed = { text: more + key.toLowerCase(), time: now };
  // The same letter again goes to the next option that starts with it.
  const same = [...typed.text].every((letter) => letter === typed.text[0]);
  const text = same ? typed.text[0]! : typed.text;
  const first = same ? from + 1 : from;
  const ordered = [...usable.filter((at) => at >= first), ...usable.filter((at) => at < first)];
  return ordered.find((index) => labelOf(options[index]!).toLowerCase().startsWith(text));
}

const css = (rules: Record<string, string | number>) =>
  Object.entries(rules)
    .map(([name, value]) => `${name}:${value} !important`)
    .join(";");
const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);

/** The open list. It lies over the page, and the page does not hear of its input. */
export class OptionList {
  readonly #element: DomElement;
  #items: { index: number; element: DomElement; look: Record<string, string | number> }[] = [];
  #at: number;
  #moved = false;

  constructor(
    readonly select: DomElement,
    /** Gets the chosen option, or undefined when the player closed the list. */
    readonly done: (index?: number) => void,
    /** Make the rows high enough for a finger. */
    touch = false,
  ) {
    const document = select.ownerDocument;
    this.#at = choiceOf(select);
    const style = getComputedStyle(select);
    const color = String(style.color);
    const background = String(style.backgroundColor);
    const [r = 0, g = 0, b = 0] = channels(color);
    // A see-through select lies over a color that only the page knows. Use one
    // on which its text can be read.
    const solid = (channels(background)[3] ?? 1) > 0.9;
    const back = solid ? background : r + 2 * g + b > 510 ? "#222" : "#fff";
    const box = select.getBoundingClientRect();
    const root = document.documentElement as DomElement;
    const { height } = document;
    const below = height - box.bottom;
    const under = below >= Math.min(240, box.top);
    const list = (this.#element = document.createElement("hylo-list"));
    const look: Record<string, string | number> = {
        display: "block",
        position: "fixed",
        "z-index": 2147483647,
        "box-sizing": "border-box",
        left: `${box.left}px`,
        top: `${box.bottom}px`,
        "min-width": `${box.width}px`,
        "max-height": `${Math.max(40, (under ? below : box.top) - 4)}px`,
        "overflow-x": "hidden",
        "overflow-y": "auto",
        padding: "4px 0",
        margin: 0,
        border: "1px solid rgb(128 128 128 / 0.5)",
        "border-radius": "4px",
        "box-shadow": "0 4px 12px rgb(0 0 0 / 0.3)",
        background: back,
        color,
        "font-family": String(style.fontFamily),
        "font-size": String(style.fontSize),
        "line-height": 1.5,
        "white-space": "pre",
        cursor: "default",
    };
    list.setAttribute("style", css(look));
    const add = (text: string, look: Record<string, string | number>) => {
      const element = document.createElement("hylo-option");
      element.textContent = text;
      element.setAttribute("style", css(look));
      list.append(element);
      return element;
    };
    let group: DomElement | null = null;
    for (const [index, option] of optionsOf(select).entries()) {
      const own = getComputedStyle(option);
      if (own.display === "none") continue;
      const parent = option.parentNode as DomElement;
      const inside = parent.localName === "optgroup";
      if (inside && parent !== group)
        add(parent.getAttribute("label") ?? "", {
          display: "block",
          padding: "0 12px",
          "font-weight": "bold",
        });
      group = inside ? parent : null;
      const value = (name: string) =>
        (own.getPropertyValue as (name: string) => string)(name).trim();
      const look = {
        ...(touch ? { display: "flex", "align-items": "center", "min-height": "44px" } : { display: "block" }),
        padding: `0 12px 0 ${inside ? 24 : 12}px`,
        color: value("--hylo-color") || "inherit",
        background: value("--hylo-background") || "none",
        opacity: isOff(option) ? 0.5 : 1,
      };
      this.#items.push({ index, element: add(labelOf(option), look), look });
    }
    root.append(list);
    // Blitz measures `bottom` from the page's height, so find the top of a list above.
    if (!under) {
      look.top = `${box.top - list.getBoundingClientRect().height}px`;
      list.setAttribute("style", css(look));
    }
    this.#light(this.#at);
  }

  #light(index: number): void {
    this.#at = index;
    for (const { index: own, element, look } of this.#items)
      element.setAttribute(
        "style",
        css(own === index ? { ...look, background: "#0a60ff", color: "#fff" } : look),
      );
    const lit = this.#items.find((item) => item.index === index)?.element.getBoundingClientRect();
    const list = this.#element.getBoundingClientRect();
    if (lit && lit.top < list.top) this.#element.scrollTop += lit.top - list.top;
    else if (lit && lit.bottom > list.bottom)
      this.#element.scrollTop += lit.bottom - list.bottom;
  }
  /** Whether a node belongs to the list. */
  has(node: DomElement): boolean {
    return this.#element.contains(node);
  }
  /** Returns whether the pointer is on the list. */
  pointer(kind: "move" | "down" | "up" | "cancel", x: number, y: number): boolean {
    const under = this.select.ownerDocument.elementFromPoint(x, y);
    const inside = under && this.has(under);
    const item = inside && this.#items.find(({ element }) => element.contains(under));
    const index = item && !isOff(optionsOf(this.select)[item.index]!) ? item.index : undefined;
    if (kind === "down" && !inside) this.done();
    else if (kind === "up" && index !== undefined && this.#moved) this.done(index);
    else if (kind === "move" && index !== undefined && index !== this.#at) this.#light(index);
    // The press that opened the list ends without a choice, unless it moved to one.
    this.#moved ||= kind !== "cancel";
    return Boolean(inside);
  }
  key(key: string): void {
    if (key === "Escape" || key === "Tab") return this.done();
    const index = optionAfter(this.select, key, this.#at);
    if (index !== undefined) this.#light(index);
    else if (key === "Enter" || key === " ") this.done(this.#at < 0 ? undefined : this.#at);
  }
  close(): void {
    this.#element.remove();
  }
}
