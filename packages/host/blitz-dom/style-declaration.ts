// `element.style`, `rule.style` and `getComputedStyle`, over the style engine.
import { standardDeclaration, standardProperty } from "../dom-composition/names.mjs";

/** The CSS name of a property of a style object, as `webkitTransform`. */
export const cssName = (key: string): string =>
  key.startsWith("--")
    ? key
    : key === "cssFloat"
      ? "float"
      : key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()).replace(/^(webkit|moz|ms)-/, "-$1-");

export type StyleAction =
  "text" | "value" | "priority" | "names" | "set" | "setImportant" | "remove" | "setText";
export const styleActions: readonly StyleAction[] = [
  "text", "value", "priority", "names", "set", "setImportant", "remove", "setText",
];
/** Returns null if the engine does not know the property or its value. */
export type StyleAccess = (action: StyleAction, name?: string, value?: string) => string | null;

const clamp = "-webkit-line-clamp";
const engineName = (name: string) => {
  const lower = name.startsWith("--") ? name : name.toLowerCase();
  return lower === clamp ? "line-clamp" : (standardProperty(lower) ?? lower);
};
/** A declaration that a page wrote, for the engine. */
function engineDeclaration(name: string, value: string): [string, string] {
  if (name.startsWith("--")) return [name, value];
  const lower = name.toLowerCase();
  if (lower !== clamp) return standardDeclaration(lower, value);
  return ["line-clamp", /^\s*\d+\s*$/.test(value) ? `${value} -webkit-legacy` : value];
}
const engineText = (css: string) =>
  /-webkit-/i.test(css)
    ? css
        .split(/;(?![^(]*\))/)
        .map((one) => {
          const [, name, value] = /^\s*([\w-]+)\s*:([^]*)$/.exec(one) ?? [];
          return name ? engineDeclaration(name, value!.trim()).join(":") : one;
        })
        .join(";")
    : css;

/**
 * Properties that games set in each frame. None is a shorthand, so a change of one leaves the
 * others, and a value needs no translation. A change of any other property can change these.
 */
const alone = new Set(
  ("transform translate rotate scale opacity left top right bottom width height display visibility color " +
    "background-color filter position z-index font-size pointer-events").split(" "),
);
const stands = (name: string) => alone.has(name) || name.startsWith("--");

/** What a page wrote to these properties and read, until the style changes in another way. */
export class StyleMemory {
  readonly written = new Map<string, string>();
  readonly read = new Map<string, string>();
  clear(): void {
    this.written.clear();
    this.read.clear();
  }
}

/** The CSS names of the properties that scripts used. */
const cssNames = new Map<string, string>();
function nameOf(key: string): string {
  let name = cssNames.get(key);
  if (name === undefined) cssNames.set(key, (name = cssName(key)));
  return name;
}

class StyleMethods {
  readonly #access: StyleAccess;
  readonly #memory: StyleMemory | undefined;
  readonly parentRule: object | null;
  constructor(access: StyleAccess, parentRule: object | null, memory?: StyleMemory) {
    this.#access = access;
    this.#memory = memory;
    this.parentRule = parentRule;
  }
  get names(): string[] {
    return this.#access("names")?.split("\n").filter(Boolean) ?? [];
  }
  get cssText(): string {
    return this.#access("text") ?? "";
  }
  set cssText(css: string) {
    this.#memory?.clear();
    this.#access("setText", "", engineText(String(css)));
  }
  get length(): number {
    return this.names.length;
  }
  item(index: number): string {
    return this.names[index] ?? "";
  }
  getPropertyValue(name: string): string {
    const memory = stands(name) ? this.#memory : undefined;
    let known = memory?.read.get(name);
    if (known === undefined) {
      known = this.#value(name);
      memory?.read.set(name, known);
    }
    return known;
  }
  #value(name: string): string {
    const value = this.#access("value", engineName(String(name))) ?? "";
    return name.toLowerCase() === clamp ? value.replace(" -webkit-legacy", "") : value;
  }
  getPropertyPriority(name: string): string {
    return this.#access("priority", engineName(String(name))) ?? "";
  }
  setProperty(name: string, value: unknown, priority?: string | null): void {
    if (priority && !/^important$/i.test(priority)) return;
    if (value == null || value === "") return void this.removeProperty(name);
    const css = String(value);
    const memory = this.#memory;
    if (memory && !priority && stands(name) && !css.includes("-webkit-")) {
      if (memory.written.get(name) === css) return;
      if (this.#access("set", name, css) === null) return;
      memory.written.set(name, css);
      memory.read.delete(name);
      return;
    }
    memory?.clear();
    this.#access(priority ? "setImportant" : "set", ...engineDeclaration(String(name), css));
  }
  removeProperty(name: string): string {
    const old = this.getPropertyValue(name);
    if (old || (!stands(name) && this.names.includes(engineName(name)))) {
      this.#memory?.clear();
      this.#access("remove", engineName(name));
    }
    return old;
  }
  [Symbol.iterator](): Iterator<string> {
    return this.names[Symbol.iterator]();
  }
}

/** The type `CSSStyleDeclaration` of a browser. */
export const CSSStyleDeclaration = StyleMethods;

/** `known` tells whether the engine has a property, for `"gap" in element.style`. */
export function styleDeclaration(
  access: StyleAccess,
  known: (name: string) => boolean,
  parentRule: object | null = null,
  memory?: StyleMemory,
): Record<string, unknown> {
  const own = new StyleMethods(access, parentRule, memory);
  const index = (key: string) => (/^\d+$/.test(key) ? own.names[Number(key)] : undefined);
  return new Proxy(own as unknown as Record<string, unknown>, {
    get(_, key) {
      if (typeof key !== "string" || key in own) {
        const value = Reflect.get(own, key, own);
        return typeof value === "function" && key !== "constructor" ? value.bind(own) : value;
      }
      if (/^\d+$/.test(key)) return index(key);
      if (key.startsWith("--")) return undefined;
      const value = own.getPropertyValue(nameOf(key));
      return value || known(engineName(nameOf(key))) ? value : undefined;
    },
    set(_, key, value) {
      if (key === "cssText") own.cssText = value;
      else if (typeof key === "string" && !(key in own) && !key.startsWith("--"))
        own.setProperty(nameOf(key), value);
      return true;
    },
    has: (_, key) =>
      key in own ||
      (typeof key === "string" &&
        (index(key) !== undefined || (!key.startsWith("--") && known(engineName(cssName(key)))))),
  });
}
