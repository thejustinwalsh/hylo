// The parts of a browser that remember something: storage, history and the
// events that a page makes itself.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** The folder where an app keeps its players' data, on each system. */
export function dataFolder(id: string): string {
  const { APPDATA, XDG_DATA_HOME } = process.env;
  if (process.platform === "darwin") return join(homedir(), "Library/Application Support", id);
  if (process.platform === "win32")
    return join(APPDATA || join(homedir(), "AppData/Roaming"), id);
  return join(XDG_DATA_HOME || join(homedir(), ".local/share"), id);
}

/** The folder for what the app can get again, which the system may empty. */
export function cacheFolder(id: string): string {
  const { LOCALAPPDATA, XDG_CACHE_HOME } = process.env;
  if (process.platform === "darwin") return join(homedir(), "Library/Caches", id);
  if (process.platform === "win32")
    return join(LOCALAPPDATA || join(homedir(), "AppData/Local"), id, "Cache");
  // Native files of an app from before native.cacheFolder().
  if (process.platform === "android" && !XDG_CACHE_HOME) return join(dataFolder(id), "cache");
  return join(XDG_CACHE_HOME || join(homedir(), ".cache"), id);
}

function readItems(file: string): [string, string][] {
  if (!existsSync(file)) return [];
  try {
    return Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, string>);
  } catch {
    // Keep what cannot be read, so that the next write does not replace it.
    renameSync(file, file + ".damaged");
    return [];
  }
}

/** `localStorage` in a file, or `sessionStorage` without one. */
export function openStorage(file?: string): { storage: object; save(): void } {
  const items = new Map(file ? readItems(file) : []);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    if (!file || timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    try {
      mkdirSync(dirname(file), { recursive: true });
      // A crash or a full disk must not leave half a file.
      writeFileSync(file + ".new", JSON.stringify(Object.fromEntries(items)));
      renameSync(file + ".new", file);
    } catch (error) {
      console.warn("The page's data was not saved:", String(error));
    }
  };
  // A game can set many items in a row, or some in each frame.
  const changed = () => {
    if (file) timer ??= setTimeout(save, 100);
  };
  const methods: Record<string, unknown> = {
    getItem: (key: string) => items.get(String(key)) ?? null,
    setItem(key: string, value: unknown) {
      if (items.get(String(key)) === String(value)) return;
      items.set(String(key), String(value));
      changed();
    },
    removeItem(key: string) {
      if (items.delete(String(key))) changed();
    },
    clear() {
      if (items.size) changed();
      items.clear();
    },
    key: (index: number) => [...items.keys()][index] ?? null,
  };
  const storage = new Proxy(methods, {
    get: (_, key) =>
      typeof key !== "string"
        ? undefined
        : key === "length"
          ? items.size
          : (methods[key] ?? items.get(key)),
    set: (_, key, value) => ((methods.setItem as (k: string, v: unknown) => void)(String(key), value), true),
    has: (_, key) => key in methods || items.has(String(key)),
    deleteProperty: (_, key) => ((methods.removeItem as (k: string) => void)(String(key)), true),
    ownKeys: () => [...items.keys()],
    getOwnPropertyDescriptor: (_, key) =>
      items.has(String(key))
        ? { value: items.get(String(key)), enumerable: true, configurable: true, writable: true }
        : undefined,
  });
  return { storage, save };
}

/** `document.cookie`. A cookie with an end date is kept in `file` for the next run. */
export function openCookies(file?: string): { read(): string; write(cookie: string): void; save(): void } {
  const { storage, save } = openStorage(file) as unknown as { storage: Storage; save(): void };
  const session = new Map<string, string>();
  return {
    save,
    read() {
      const all = new Map(session);
      for (const name of Object.keys(storage)) {
        const [end, value] = JSON.parse(storage.getItem(name)!) as [number, string];
        if (end > Date.now()) all.set(name, value);
        else storage.removeItem(name);
      }
      return [...all].map(([name, value]) => (name ? `${name}=${value}` : value)).join("; ");
    },
    write(cookie) {
      const [pair = "", ...options] = String(cookie).split(";");
      const at = pair.indexOf("=");
      const name = pair.slice(0, Math.max(at, 0)).trim();
      const value = pair.slice(at + 1).trim();
      if (!name && !value) return;
      let end: number | undefined;
      for (const option of options) {
        const [, key, text = ""] = /^\s*([\w-]+)\s*(?:=\s*(.*?))?\s*$/.exec(option) ?? [];
        if (/^max-age$/i.test(key ?? "") && /^-?\d+$/.test(text)) {
          end = Date.now() + Number(text) * 1000;
          break;
        }
        const date = /^expires$/i.test(key ?? "") ? Date.parse(text) : NaN;
        if (!Number.isNaN(date)) end = date;
      }
      session.delete(name);
      storage.removeItem(name);
      if (end === undefined) session.set(name, value);
      else if (end > Date.now()) storage.setItem(name, JSON.stringify([end, value]));
    },
  };
}

/** An event class whose instances have the fields of their options. */
class UiEvent extends Event {
  constructor(type: string, options: EventInit & Record<string, unknown> = {}) {
    super(type, options);
    for (const [name, value] of Object.entries(options))
      if (!Object.hasOwn(Event.prototype, name))
        Object.defineProperty(this, name, { value, enumerable: true, configurable: true });
  }
  get detail() {
    return 0;
  }
}
type Place = {
  clientLeft: number;
  clientTop: number;
  toLocal?(x: number, y: number): { x: number; y: number };
};
/** The document gives its own events their offsets, and these are for those that a page creates. */
class MouseEvent extends UiEvent {
  #local() {
    const { clientX = 0, clientY = 0 } = this as { clientX?: number; clientY?: number };
    const target = this.target as unknown as Place | null;
    const local = target?.toLocal?.(clientX, clientY);
    if (!local) return { x: clientX, y: clientY };
    return { x: local.x - target!.clientLeft, y: local.y - target!.clientTop };
  }
  get offsetX() {
    return this.#local().x;
  }
  get offsetY() {
    return this.#local().y;
  }
}
export const eventClasses = {
  UIEvent: UiEvent,
  KeyboardEvent: class KeyboardEvent extends UiEvent {},
  MouseEvent,
  PointerEvent: class PointerEvent extends MouseEvent {},
  WheelEvent: class WheelEvent extends MouseEvent {},
  TouchEvent: class TouchEvent extends UiEvent {},
  FocusEvent: class FocusEvent extends UiEvent {},
  InputEvent: class InputEvent extends UiEvent {},
  CommandEvent: class CommandEvent extends UiEvent {},
  ToggleEvent: class ToggleEvent extends UiEvent {},
  TransitionEvent: class TransitionEvent extends UiEvent {},
  AnimationPlaybackEvent: class AnimationPlaybackEvent extends UiEvent {},
  AnimationEvent: class AnimationEvent extends UiEvent {},
  CompositionEvent: class CompositionEvent extends UiEvent {},
  ClipboardEvent: class ClipboardEvent extends UiEvent {},
  MediaQueryListEvent: class MediaQueryListEvent extends UiEvent {},
  FormDataEvent: class FormDataEvent extends UiEvent {},
  DragEvent: class DragEvent extends MouseEvent {},
  PopStateEvent: class PopStateEvent extends UiEvent {},
  HashChangeEvent: class HashChangeEvent extends UiEvent {},
  SubmitEvent: class SubmitEvent extends UiEvent {},
  PageTransitionEvent: class PageTransitionEvent extends UiEvent {},
  GamepadEvent: class GamepadEvent extends UiEvent {},
  PromiseRejectionEvent: class PromiseRejectionEvent extends UiEvent {},
  StorageEvent: class StorageEvent extends UiEvent {},
};
