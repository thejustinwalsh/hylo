// What a drag, a copy or a paste carries, and dragging an element of the page.
import type { DomDocument, DomElement } from "./dom.ts";

/** In the order of `DROP_EFFECTS` in src/events.rs. */
export const dropEffects = ["none", "copy", "move", "link"] as const;
export type DropEffect = (typeof dropEffects)[number];
const formatOf = (format: string) => {
  const name = String(format).toLowerCase();
  return name === "text" ? "text/plain" : name === "url" ? "text/uri-list" : name;
};

/** Files as the page gets them: an array with `item`. */
export function fileList(files: readonly File[]): File[] & { item(index: number): File | null } {
  return Object.defineProperty([...files], "item", {
    value: (index: number) => files[index] ?? null,
  }) as never;
}

type Item = { kind: "string"; type: string; text: string } | { kind: "file"; type: string; file?: File };

export class DataTransfer {
  #items: Item[] = [];
  /** `write` in `dragstart`, `copy` and `cut`, `hidden` until the drop, and `read` after it. */
  mode: "write" | "hidden" | "read" = "write";
  effectAllowed = "none";
  #effect: DropEffect = "none";
  /** Blitz decides with `dropEffect` whether the page takes the drop. */
  effectChanged?: (effect: DropEffect) => void;

  /** What the player drags in from outside. The names of files come with the drop. */
  static of(files: readonly File[] | undefined): DataTransfer {
    const data = new DataTransfer();
    data.#items = files?.map((file) => ({ kind: "file", type: file.type, file })) ?? [
      { kind: "file", type: "" },
    ];
    data.mode = files ? "read" : "hidden";
    data.effectAllowed = "all";
    return data;
  }
  static withText(text: string): DataTransfer {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    data.mode = "read";
    return data;
  }

  get dropEffect(): DropEffect {
    return this.#effect;
  }
  set dropEffect(effect: DropEffect) {
    if (!dropEffects.includes(effect)) return;
    this.#effect = effect;
    this.effectChanged?.(effect);
  }
  /** Blitz chose the effect that an event starts with. */
  start(effect: DropEffect): void {
    this.#effect = effect;
  }
  get types(): readonly string[] {
    const types = this.#items.flatMap((item) => (item.kind === "string" ? [item.type] : []));
    if (this.#items.some((item) => item.kind === "file")) types.push("Files");
    return Object.freeze(types);
  }
  get files() {
    const files = this.mode === "hidden" ? [] : this.#items;
    return fileList(files.flatMap((item) => (item.kind === "file" && item.file ? [item.file] : [])));
  }
  get items() {
    const { mode } = this;
    const list = this.#items.map((item) => ({
      kind: item.kind,
      type: item.type,
      getAsFile: () => (item.kind === "file" && mode !== "hidden" ? (item.file ?? null) : null),
      getAsString(callback?: (text: string) => void) {
        if (item.kind === "string" && mode !== "hidden" && callback)
          queueMicrotask(() => callback(item.text));
      },
      webkitGetAsEntry: () => null,
    }));
    return Object.assign(list, {
      add: (data: string | File, type = "") => {
        if (typeof data === "string") this.setData(type, data);
        else if (this.mode === "write") this.#items.push({ kind: "file", type: data.type, file: data });
      },
      remove: (index: number) => void (this.mode === "write" && this.#items.splice(index, 1)),
      clear: () => this.clearData(),
    });
  }
  getData(format: string): string {
    if (this.mode === "hidden") return "";
    const type = formatOf(format);
    const found = this.#items.find((item) => item.kind === "string" && item.type === type);
    return found?.kind === "string" ? found.text : "";
  }
  setData(format: string, text: string): void {
    if (this.mode !== "write") return;
    const type = formatOf(format);
    this.#items = this.#items.filter((item) => item.kind !== "string" || item.type !== type);
    this.#items.push({ kind: "string", type, text: String(text) });
  }
  clearData(format?: string): void {
    if (this.mode !== "write") return;
    const type = format === undefined ? undefined : formatOf(format);
    this.#items = this.#items.filter(
      (item) => item.kind === "file" || (type !== undefined && item.type !== type),
    );
  }
  /** Nothing follows the pointer here, so there is no picture to change. */
  setDragImage(): void {}
}

type Point = { clientX: number; clientY: number };
/** The player drags an element with `draggable`. Blitz finds what is under the pointer. */
export class ElementDrag {
  #pressed?: Point & { source: DomElement };
  #source?: DomElement;
  readonly #document: DomDocument;
  constructor(document: DomDocument) {
    this.#document = document;
  }
  /** Returns whether the pointer's event belongs to a drag, and the page must not see it. */
  pointer(kind: "move" | "down" | "up" | "cancel", at: Point & { button: number }): boolean {
    if (this.#source) {
      if (kind === "move") this.#move(at);
      else if (kind !== "down") this.end(at, kind === "up");
      return true;
    }
    if (kind === "down" && at.button === 0) {
      const under = this.#document.elementFromPoint(at.clientX, at.clientY) as DomElement | null;
      const source = under?.closest("[draggable]");
      this.#pressed =
        source?.getAttribute("draggable")?.toLowerCase() === "true"
          ? { source, clientX: at.clientX, clientY: at.clientY }
          : undefined;
    } else if (kind !== "move") this.#pressed = undefined;
    return false;
  }
  /** The page has had a move. It starts a drag when the pointer is far enough. */
  moved(at: Point): void {
    const start = this.#pressed;
    if (!start || Math.hypot(at.clientX - start.clientX, at.clientY - start.clientY) <= 3) return;
    this.#pressed = undefined;
    const transfer = new DataTransfer();
    transfer.effectAllowed = "uninitialized";
    if (!start.source.isConnected || !this.#send(start.source, "dragstart", start, transfer)) return;
    transfer.mode = "hidden";
    this.#document.transfer = transfer;
    this.#document.cancelPointer(at);
    this.#source = start.source;
    this.#move(at);
  }
  #move(at: Point): void {
    this.#send(this.#source!, "drag", at);
    this.#document.dragInput("over", at);
  }
  end(at: Point, drop: boolean): void {
    const source = this.#source;
    if (!source) return;
    this.#source = undefined;
    const { transfer } = this.#document;
    if (drop && transfer) transfer.mode = "read";
    const effect = this.#document.dragInput(drop ? "drop" : "leave", at);
    transfer?.start(drop ? effect : "none");
    this.#send(source, "dragend", at, transfer);
    this.#document.transfer = undefined;
  }
  get active(): boolean {
    return Boolean(this.#source);
  }
  #send(source: DomElement, type: string, at: Point, dataTransfer = this.#document.transfer) {
    return this.#document.sendDrag(source, type, at, dataTransfer);
  }
}
