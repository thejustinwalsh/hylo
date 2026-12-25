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

class StyleMethods {
  readonly #access: StyleAccess;
  readonly parentRule: object | null;
  constructor(access: StyleAccess, parentRule: object | null) {
    this.#access = access;
    this.parentRule = parentRule;
  }
  get names(): string[] {
    return this.#access("names")?.split("\n").filter(Boolean) ?? [];
  }
  get cssText(): string {
    return this.#access("text") ?? "";
  }
  set cssText(css: string) {
    this.#access("setText", "", engineText(String(css)));
  }
  get length(): number {
    return this.names.length;
  }
  item(index: number): string {
    return this.names[index] ?? "";
  }
  getPropertyValue(name: string): string {
    const value = this.#access("value", engineName(String(name))) ?? "";
    return name.toLowerCase() === clamp ? value.replace(" -webkit-legacy", "") : value;
  }
  getPropertyPriority(name: string): string {
    return this.#access("priority", engineName(String(name))) ?? "";
  }
  setProperty(name: string, value: unknown, priority?: string | null): void {
    if (priority && !/^important$/i.test(priority)) return;
    if (value == null || value === "") return void this.removeProperty(name);
    const [property, css] = engineDeclaration(String(name), String(value));
    this.#access(priority ? "setImportant" : "set", property, css);
  }
  removeProperty(name: string): string {
    const old = this.getPropertyValue(name);
    if (old || this.names.includes(engineName(name))) this.#access("remove", engineName(name));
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
): Record<string, unknown> {
  const own = new StyleMethods(access, parentRule);
  const index = (key: string) => (/^\d+$/.test(key) ? own.names[Number(key)] : undefined);
  return new Proxy(own as unknown as Record<string, unknown>, {
    get(_, key) {
      if (typeof key !== "string" || key in own) {
        const value = Reflect.get(own, key, own);
        return typeof value === "function" && key !== "constructor" ? value.bind(own) : value;
      }
      if (/^\d+$/.test(key)) return index(key);
      if (key.startsWith("--")) return undefined;
      const value = own.getPropertyValue(cssName(key));
      return value || known(engineName(cssName(key))) ? value : undefined;
    },
    set(_, key, value) {
      if (key === "cssText") own.cssText = value;
      else if (typeof key === "string" && !(key in own) && !key.startsWith("--"))
        own.setProperty(cssName(key), value);
      return true;
    },
    has: (_, key) =>
      key in own ||
      (typeof key === "string" &&
        (index(key) !== undefined || (!key.startsWith("--") && known(engineName(cssName(key)))))),
  });
}
