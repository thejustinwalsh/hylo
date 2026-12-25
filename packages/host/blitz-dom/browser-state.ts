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

interface Place {
  href: string;
  search: string;
  hash: string;
  pathname: string;
}

/** The session's history. `location` follows it, and no page loads. */
export function createHistory(location: Place, popped: (state: unknown) => void) {
  const entries: { state: unknown; href: string }[] = [{ state: null, href: location.href }];
  let at = 0;
  const show = (href: string) => {
    const { search, hash, pathname } = new URL(href);
    Object.assign(location, { href, search, hash, pathname });
  };
  const entry = (state: unknown, url?: string | URL | null) => {
    const href = url == null ? location.href : new URL(url, location.href).href;
    show(href);
    return { state: structuredClone(state), href };
  };
  const go = (by = 0) => {
    const next = entries[at + by];
    if (!next || !by) return;
    at += by;
    setTimeout(() => {
      show(next.href);
      popped(next.state);
    });
  };
  return {
    scrollRestoration: "auto",
    get length() {
      return entries.length;
    },
    get state() {
      return entries[at]!.state;
    },
    pushState(state: unknown, _title?: string, url?: string | URL | null) {
      entries.splice(++at, Infinity, entry(state, url));
    },
    replaceState(state: unknown, _title?: string, url?: string | URL | null) {
      entries[at] = entry(state, url);
    },
    go,
    back: () => go(-1),
    forward: () => go(1),
  };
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
export const eventClasses = {
  UIEvent: UiEvent,
  KeyboardEvent: class KeyboardEvent extends UiEvent {},
  MouseEvent: class MouseEvent extends UiEvent {},
  PointerEvent: class PointerEvent extends UiEvent {},
  WheelEvent: class WheelEvent extends UiEvent {},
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
  DragEvent: class DragEvent extends UiEvent {},
  PopStateEvent: class PopStateEvent extends UiEvent {},
  HashChangeEvent: class HashChangeEvent extends UiEvent {},
  StorageEvent: class StorageEvent extends UiEvent {},
};
