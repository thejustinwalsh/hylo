// What the `popover` attribute does in browsers. An open popover gets a high `z-index`, as
// a modal dialog does. native-css.mjs has the styles.
import type { Dialogs } from "./dialog.ts";
import type { DomElement } from "./dom.ts";

interface Open {
  popover: DomElement;
  back: DomElement;
  level: number;
  /** The button that opened it. */
  source?: DomElement;
  /** What had the focus before. */
  before?: DomElement;
}

/** `null` for an element that is no popover. */
export function popoverKind(element: DomElement): "auto" | "hint" | "manual" | null {
  const value = element.getAttribute("popover")?.toLowerCase();
  if (value === undefined) return null;
  return value === "" || value === "auto" ? "auto" : value === "hint" ? "hint" : "manual";
}

export class Popovers {
  /** From the bottom to the top. */
  #open: Open[] = [];
  #pressed: Open | undefined;
  constructor(readonly dialogs: Dialogs) {}

  /** The level of the top one, or 0. */
  get level(): number {
    return this.#open.at(-1)?.level ?? 0;
  }
  isOpen(popover: DomElement): boolean {
    return this.#open.some((entry) => entry.popover === popover);
  }
  /** Whether the element can open now. Throws as browsers do when it never can. */
  #check(popover: DomElement): void {
    if (popoverKind(popover) === null)
      throw new DOMException("The element has no popover attribute.", "NotSupportedError");
    if (!popover.isConnected)
      throw new DOMException("The popover is not in the page.", "InvalidStateError");
    if (popover.localName === "dialog" && popover.open)
      throw new DOMException("The dialog is open.", "InvalidStateError");
  }
  /** The open popover that an element is in, or that a button in it controls. */
  #around(element: DomElement | undefined, invokers = false): Open | undefined {
    let found: Open | undefined;
    const raise = (entry: Open | undefined) => {
      if (entry && (!found || this.#open.indexOf(entry) > this.#open.indexOf(found))) found = entry;
    };
    raise(this.#open.findLast(({ popover }) => element && popover.contains(element)));
    const button = invokers ? element?.closest("button,input") : undefined;
    const controlled = button && this.controlled(button);
    if (controlled) raise(this.#open.find(({ popover }) => popover === controlled));
    return found;
  }

  show(popover: DomElement, source?: DomElement): void {
    this.#check(popover);
    if (this.isOpen(popover)) return;
    const { document, send } = this.dialogs;
    const fields = { oldState: "closed", newState: "open", source: source ?? null };
    if (!send(popover, "beforetoggle", { ...fields, cancelable: true })) return;
    if (this.isOpen(popover) || !popover.isConnected || popoverKind(popover) === null) return;
    const kind = popoverKind(popover);
    if (kind !== "manual") {
      const outer = this.#around(popover.parentElement as DomElement) ?? this.#around(source);
      this.closeAbove(outer?.popover, kind === "hint" ? ["hint"] : ["auto", "hint"]);
    }
    this.dialogs.toggled(popover, "open", source);
    const { activeElement, body } = document;
    const level = this.dialogs.nextLevel();
    const back = document.createElement("hylo-backdrop");
    back.setAttribute("hylo-level", String(level));
    popover.setAttribute("hylo-popover", String(level));
    popover.after(back);
    const before = activeElement === body ? undefined : activeElement;
    this.#open.push({ popover, back, level, source, before });
    const first = popover.autofocus
      ? popover
      : popover.querySelectorAll("[autofocus]").find((element) => element.isFocusable);
    if (first) document.setFocus(first);
  }
  hide(popover: DomElement, refocus = true, silent = false, source?: DomElement): void {
    const entry = this.#open.find((entry) => entry.popover === popover);
    if (!entry) return;
    if (popoverKind(popover) !== "manual") this.closeAbove(popover, ["auto", "hint"], refocus);
    const { document, send } = this.dialogs;
    if (!silent) {
      const fields = { oldState: "open", newState: "closed", source: source ?? null };
      send(popover, "beforetoggle", { ...fields, cancelable: false });
      if (!this.#open.includes(entry)) return;
      this.dialogs.toggled(popover, "closed", source);
    }
    this.#open.splice(this.#open.indexOf(entry), 1);
    entry.back.remove();
    popover.removeAttribute("hylo-popover");
    const { before } = entry;
    const held = popover.contains(document.activeElement);
    if (refocus && held && before?.isConnected && before.isFocusable) document.setFocus(before);
  }
  toggle(popover: DomElement, force?: boolean, source?: DomElement): boolean {
    const open = this.isOpen(popover);
    if (open && force !== true) this.hide(popover, true, false, source);
    else if (!open && force !== false) this.show(popover, source);
    else this.#check(popover);
    return this.isOpen(popover);
  }
  /** Close those that a press elsewhere closes, down to one that stays. */
  closeAbove(stays: DomElement | undefined, kinds = ["auto", "hint"], refocus = false): void {
    const from = this.#open.findIndex(({ popover }) => popover === stays) + 1;
    for (const { popover } of this.#open.slice(from).reverse())
      if (kinds.includes(popoverKind(popover) ?? "")) this.hide(popover, refocus);
  }

  /** The popover of a button's `popovertarget` or `commandfor`. */
  controlled(button: DomElement): DomElement | null {
    const id = button.getAttribute("popovertarget") ?? button.getAttribute("commandfor");
    const target = id ? this.dialogs.document.getElementById(id) : null;
    return target && popoverKind(target) !== null ? target : null;
  }
  /** Returns whether the button controls a popover. */
  press(button: DomElement): boolean {
    const popover = this.controlled(button);
    if (!popover) return false;
    let action = button.getAttribute("popovertargetaction")?.toLowerCase() ?? "toggle";
    if (!button.hasAttribute("popovertarget")) {
      const command = button.getAttribute("command")?.toLowerCase() ?? "";
      if (!this.dialogs.send(popover, "command", { command, source: button })) return true;
      if (!command.endsWith("-popover")) return false;
      action = command.replace("-popover", "");
    }
    const open = this.isOpen(popover);
    if (open && action !== "show") this.hide(popover, true, false, button);
    else if (!open && action !== "hide") this.show(popover, button);
    return true;
  }
  /** A press and release outside of a popover close it. */
  pointer(type: string, element: DomElement): void {
    if (!this.#open.length) return;
    const under = this.#around(element, true);
    if (type === "pointerdown") this.#pressed = under;
    else if (type === "mouseup") {
      if (under === this.#pressed) this.closeAbove(under?.popover);
      this.#pressed = undefined;
    }
  }
  /** Escape closes the top one, if it is over `level`. */
  escape(level: number): boolean {
    const top = this.#open.findLast(({ popover }) => popoverKind(popover) !== "manual");
    if (!top || top.level < level) return false;
    this.hide(top.popover);
    return true;
  }
  flush(): void {
    for (const { popover } of [...this.#open])
      if (!popover.isConnected) this.hide(popover, false, true);
      else if (popoverKind(popover) === null) this.hide(popover);
  }
}
