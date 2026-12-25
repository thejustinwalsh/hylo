// What `<dialog>` does in browsers. Blitz has no top layer, so an open modal
// dialog gets a high `z-index`, and the element after it is its backdrop.
// native-css.mjs has the styles of both.
import type { DomDocument, DomElement } from "./dom.ts";
import { Popovers } from "./popover.ts";

const controls = "a,button,input,select,summary,textarea,[tabindex]";
type Send = (target: DomElement, type: string, fields?: object) => boolean;

export class Dialogs {
  /** The open modal dialogs, from the bottom to the top. */
  #modals: { dialog: DomElement; back: DomElement }[] = [];
  /** What had the focus before each dialog opened. */
  #before = new Map<DomElement, DomElement>();
  #results = new Map<DomElement, string>();
  /** Changed dialogs, for the events that browsers send after the script. */
  #closed: DomElement[] = [];
  #toggles = new Map<DomElement, { oldState: string; newState: string; source: DomElement | null }>();
  #pressed = false;

  constructor(
    readonly document: DomDocument,
    readonly send: Send,
  ) {}

  readonly popovers = new Popovers(this);
  /** For what opens now, over everything else. */
  nextLevel(): number {
    const modal = Number(this.top?.getAttribute("hylo-modal") ?? 0);
    return Math.min(8, Math.max(modal, this.popovers.level) + 1);
  }
  get top(): DomElement | undefined {
    return this.#modals.at(-1)?.dialog;
  }
  /** Whether a modal dialog or an `inert` element keeps the player away from the element. */
  blocks(element: DomElement): boolean {
    return Boolean((this.top && !this.top.contains(element)) || element.closest("[inert]"));
  }
  /** Browsers send what happens on a backdrop to its dialog. */
  behind(element: DomElement): DomElement {
    if (element.localName !== "hylo-backdrop") return element;
    return this.#modals.find(({ back }) => back === element)?.dialog ?? element;
  }

  open(dialog: DomElement, modal: boolean): void {
    const isModal = this.#modals.some((entry) => entry.dialog === dialog);
    if (dialog.open && isModal === modal) return;
    if (dialog.open || (modal && !dialog.isConnected))
      throw new DOMException("The dialog is open or not in the page", "InvalidStateError");
    if (!this.send(dialog, "beforetoggle", { oldState: "closed", newState: "open" })) return;
    if (dialog.open || (modal && !dialog.isConnected)) return;
    this.toggled(dialog, "open");
    const { activeElement } = this.document;
    if (activeElement !== this.document.body) this.#before.set(dialog, activeElement);
    dialog.open = true;
    if (modal) {
      const back = this.document.createElement("hylo-backdrop");
      this.popovers.closeAbove(undefined);
      const level = this.nextLevel();
      back.setAttribute("hylo-level", String(level));
      dialog.setAttribute("hylo-modal", String(level));
      dialog.after(back);
      this.#modals.push({ dialog, back });
    }
    const inside = dialog.querySelectorAll(controls).filter((element) => this.#takesFocus(element));
    const first = inside.find((element) => element.autofocus) ?? inside[0];
    this.document.setFocus(first ?? dialog);
  }
  close(dialog: DomElement, result?: string): void {
    if (!dialog.open) return;
    this.send(dialog, "beforetoggle", { oldState: "open", newState: "closed" });
    if (!dialog.open) return;
    this.toggled(dialog, "closed");
    dialog.open = false;
    this.#lower(dialog);
    if (result !== undefined) this.setResult(dialog, result);
    const before = this.#before.get(dialog);
    this.#before.delete(dialog);
    const { activeElement, body } = this.document;
    if (activeElement === body || dialog.contains(activeElement))
      this.document.setFocus(before?.isConnected && before.isFocusable ? before : null);
    this.#closed.push(dialog);
  }
  /** Close as Escape does: the page can prevent it. */
  request(dialog: DomElement, result?: string): void {
    if (dialog.open && this.send(dialog, "cancel")) this.close(dialog, result);
  }
  result(dialog: DomElement): string {
    return this.#results.get(dialog) ?? "";
  }
  setResult(dialog: DomElement, result: string): void {
    this.#results.set(dialog, String(result));
  }

  /** Returns whether the form closes a dialog instead of sending its fields. */
  submitted(form: DomElement, submitter: DomElement | null): boolean {
    const method = submitter?.getAttribute("formmethod") ?? form.getAttribute("method");
    if (method?.toLowerCase() !== "dialog") return false;
    const dialog = form.closest("dialog");
    if (dialog) this.close(dialog, submitter?.getAttribute("value") ?? undefined);
    return true;
  }
  /** Returns whether the button controls a dialog. */
  command(button: DomElement): boolean {
    const id = button.getAttribute("commandfor");
    const dialog = id ? this.document.getElementById(id) : null;
    if (button.localName !== "button" || dialog?.localName !== "dialog") return false;
    const command = button.getAttribute("command")?.toLowerCase();
    if (!this.send(dialog, "command", { command, source: button })) return true;
    const result = button.getAttribute("value") ?? undefined;
    if (command === "show-modal" && !dialog.open) this.open(dialog, true);
    if (command === "close") this.close(dialog, result);
    if (command === "request-close") this.request(dialog, result);
    return true;
  }
  /** Returns whether the key did something. */
  key(key: string, back: boolean): boolean {
    const { top } = this;
    if (key === "Escape" && this.popovers.escape(Number(top?.getAttribute("hylo-modal") ?? 0)))
      return true;
    if (key === "Escape" && top) {
      if (top.getAttribute("closedby") !== "none") this.request(top);
      return true;
    }
    if (key !== "Tab" || !(top || this.document.querySelector("[inert]"))) return false;
    const inside = (top ?? this.document.body)
      .querySelectorAll(controls)
      .filter((element) => element.tabIndex >= 0 && this.#takesFocus(element));
    const step = back ? -1 : 1;
    const at = inside.indexOf(this.document.activeElement);
    const next = inside.at(at < 0 ? (back ? -1 : 0) : (at + step) % inside.length);
    next?.focus();
    if (next?.localName === "input" && next.isTextField) next.select();
    return true;
  }
  /** A click on the backdrop closes a dialog with `closedby="any"`. */
  pointer(type: string, element: DomElement): void {
    this.popovers.pointer(type, this.behind(element));
    const { top } = this;
    const outside = element.localName === "hylo-backdrop";
    const closes = outside && this.#pressed && top?.getAttribute("closedby") === "any";
    if (type === "mouseup" && closes) this.request(top);
    this.#pressed = type === "pointerdown" && outside;
  }
  flush(): void {
    this.popovers.flush();
    for (const { dialog } of [...this.#modals])
      if (!dialog.open || !dialog.isConnected) this.#lower(dialog);
    for (const dialog of this.#closed.splice(0)) this.send(dialog, "close");
    const toggles = [...this.#toggles];
    this.#toggles.clear();
    for (const [element, fields] of toggles) this.send(element, "toggle", fields);
  }

  #takesFocus(element: DomElement): boolean {
    return element.isFocusable && element.checkVisibility({ visibilityProperty: true });
  }
  #lower(dialog: DomElement): void {
    const at = this.#modals.findIndex((entry) => entry.dialog === dialog);
    if (at < 0) return;
    this.#modals.splice(at, 1)[0]!.back.remove();
    dialog.removeAttribute("hylo-modal");
  }
  /** The page hears of all changes since the last frame as one. */
  toggled(element: DomElement, newState: "open" | "closed", source?: DomElement): void {
    const oldState = this.#toggles.get(element)?.oldState ?? (newState === "open" ? "closed" : "open");
    // The last change is the last to be told.
    this.#toggles.delete(element);
    this.#toggles.set(element, { oldState, newState, source: source ?? null });
  }
}

/** Give a `<dialog>` the functions that other elements lack. */
export function supportDialog(element: DomElement, dialogs: Dialogs): void {
  const value = (value: unknown) => ({ configurable: true, writable: true, value });
  Object.defineProperties(element, {
    show: value(() => dialogs.open(element, false)),
    showModal: value(() => dialogs.open(element, true)),
    close: value((result?: string) => dialogs.close(element, result)),
    requestClose: value((result?: string) => dialogs.request(element, result)),
    returnValue: {
      configurable: true,
      get: () => dialogs.result(element),
      set: (result: string) => dialogs.setResult(element, result),
    },
  });
}
