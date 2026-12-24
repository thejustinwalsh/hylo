// URL over Ada, a native parser of the URL Standard, and URLSearchParams.
import { native, type UrlParts } from "../native.ts";

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const encoder = new TextEncoder();
/** A string whose lone surrogates are replaced, as in a USVString. */
const usv = (value: unknown) => String(value).toWellFormed();

function decode(text: string): string {
  const spaced = text.replaceAll("+", " ");
  if (!spaced.includes("%")) return spaced;
  const from = encoder.encode(spaced);
  const to = new Uint8Array(from.length);
  let length = 0;
  for (let index = 0; index < from.length; index++) {
    const code =
      from[index] === 37
        ? /^[\da-f]{2}$/i.exec(String.fromCharCode(from[index + 1] ?? 0, from[index + 2] ?? 0))
        : null;
    to[length++] = code ? parseInt(code[0], 16) : from[index]!;
    if (code) index += 2;
  }
  return decoder.decode(to.subarray(0, length));
}
const encode = (text: string) =>
  encodeURIComponent(text)
    .replace(/[!'()~]/g, (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase())
    .replaceAll("%20", "+");
const parse = (text: string): [string, string][] =>
  text
    .split("&")
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf("=");
      return at < 0 ? [decode(pair), ""] : [decode(pair.slice(0, at)), decode(pair.slice(at + 1))];
    });

let update: (params: URLSearchParams, search: string) => void;
let attach: (params: URLSearchParams, changed: (search: string) => void) => void;

export class URLSearchParams {
  #list: [string, string][] = [];
  #changed: ((search: string) => void) | undefined;
  static {
    update = (params, search) => void (params.#list = parse(search.replace(/^\?/, "")));
    attach = (params, changed) => void (params.#changed = changed);
  }
  constructor(init: unknown = "") {
    if ((typeof init === "object" && init !== null) || typeof init === "function") {
      const iterate = (init as Iterable<unknown>)[Symbol.iterator];
      if (iterate !== undefined && iterate !== null) {
        for (const pair of init as Iterable<Iterable<unknown>>) {
          const entry = typeof pair === "object" && pair !== null ? [...pair] : [];
          if (entry.length !== 2)
            throw new TypeError("URLSearchParams needs pairs of a name and a value");
          this.#list.push([usv(entry[0]), usv(entry[1])]);
        }
      } else {
        // Two names can become equal without their lone surrogates. The last one stays.
        const record = new Map<string, string>();
        for (const key of Reflect.ownKeys(init)) {
          if (!Object.getOwnPropertyDescriptor(init, key)?.enumerable) continue;
          if (typeof key === "symbol") throw new TypeError("A name cannot be a symbol");
          record.set(usv(key), usv((init as Record<string, unknown>)[key]));
        }
        this.#list = [...record];
      }
    } else this.#list = parse(usv(init).replace(/^\?/, ""));
  }
  #set(list: [string, string][]): void {
    this.#list = list;
    this.#changed?.(this.toString());
  }
  get size(): number {
    return this.#list.length;
  }
  append(...args: [name: string, value: string]): void {
    need(args, 2);
    this.#set([...this.#list, [usv(args[0]), usv(args[1])]]);
  }
  delete(...args: [name: string, value?: string]): void {
    need(args, 1);
    this.#set(this.#list.filter((entry) => !matches(entry, args)));
  }
  get(...args: [name: string]): string | null {
    need(args, 1);
    return this.#list.find((entry) => matches(entry, args))?.[1] ?? null;
  }
  getAll(...args: [name: string]): string[] {
    need(args, 1);
    return this.#list.filter((entry) => matches(entry, args)).map(([, value]) => value);
  }
  has(...args: [name: string, value?: string]): boolean {
    need(args, 1);
    return this.#list.some((entry) => matches(entry, args));
  }
  set(...args: [name: string, value: string]): void {
    need(args, 2);
    const name = usv(args[0]);
    const list = [...this.#list];
    const first = list.findIndex(([other]) => other === name);
    if (first < 0) list.push([name, usv(args[1])]);
    else list[first] = [name, usv(args[1])];
    this.#set(list.filter(([other], index) => other !== name || index === first || first < 0));
  }
  sort(): void {
    this.#set([...this.#list].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }
  forEach(
    ...args: [call: (value: string, name: string, params: URLSearchParams) => void, self?: unknown]
  ): void {
    need(args, 1);
    if (typeof args[0] !== "function") throw new TypeError("forEach needs a function");
    for (const [name, value] of this) args[0].call(args[1], value, name, this);
  }
  // The list can change while a program goes through it.
  *entries(): IterableIterator<[string, string]> {
    for (let index = 0; index < this.#list.length; index++) {
      const [name, value] = this.#list[index]!;
      yield [name, value];
    }
  }
  *keys(): IterableIterator<string> {
    for (const [name] of this) yield name;
  }
  *values(): IterableIterator<string> {
    for (const [, value] of this) yield value;
  }
  [Symbol.iterator](): IterableIterator<[string, string]> {
    return this.entries();
  }
  toString(): string {
    return this.#list.map(([name, value]) => encode(name) + "=" + encode(value)).join("&");
  }
  get [Symbol.toStringTag]() {
    return "URLSearchParams";
  }
}
function need(args: readonly unknown[], count: number): void {
  if (args.length < count) throw new TypeError(`Not enough arguments: ${args.length} of ${count}`);
}
function matches([name, value]: [string, string], args: readonly unknown[]): boolean {
  return name === usv(args[0]) && (args[1] === undefined || value === usv(args[1]));
}

function parts(url: unknown, base: unknown): UrlParts | null {
  return native.urlParse(usv(url), base === undefined ? undefined : usv(base));
}
export class URL {
  #parts: UrlParts;
  #params: URLSearchParams | undefined;
  constructor(url: unknown, base?: unknown) {
    if (arguments.length === 0) throw new TypeError("URL needs an address");
    const parsed = parts(url, base);
    if (!parsed) throw Object.assign(new TypeError("Invalid URL"), { code: "ERR_INVALID_URL" });
    this.#parts = parsed;
  }
  static canParse(url: unknown, base?: unknown): boolean {
    if (arguments.length === 0) throw new TypeError("URL.canParse needs an address");
    return parts(url, base) !== null;
  }
  static parse(url: unknown, base?: unknown): URL | null {
    return URL.canParse(url, base) ? new URL(url, base) : null;
  }
  #set(part: string, value: unknown): void {
    const next = native.urlSet(this.#parts[0], part, usv(value));
    if (!next) throw new TypeError("Invalid URL");
    this.#parts = next;
    if (this.#params && (part === "search" || part === "href")) update(this.#params, next[9]);
  }
  get searchParams(): URLSearchParams {
    if (!this.#params) {
      this.#params = new URLSearchParams(this.search);
      attach(this.#params, (search) => {
        this.#parts = native.urlSet(this.#parts[0], "search", search)!;
      });
    }
    return this.#params;
  }
  toString(): string {
    return this.#parts[0];
  }
  toJSON(): string {
    return this.#parts[0];
  }
  get [Symbol.toStringTag]() {
    return "URL";
  }
  get href(): string {
    return this.#parts[0];
  }
  set href(value: unknown) {
    this.#set("href", value);
  }
  get origin(): string {
    return this.#parts[1];
  }
  get protocol(): string {
    return this.#parts[2];
  }
  set protocol(value: unknown) {
    this.#set("protocol", value);
  }
  get username(): string {
    return this.#parts[3];
  }
  set username(value: unknown) {
    this.#set("username", value);
  }
  get password(): string {
    return this.#parts[4];
  }
  set password(value: unknown) {
    this.#set("password", value);
  }
  get host(): string {
    return this.#parts[5];
  }
  set host(value: unknown) {
    this.#set("host", value);
  }
  get hostname(): string {
    return this.#parts[6];
  }
  set hostname(value: unknown) {
    this.#set("hostname", value);
  }
  get port(): string {
    return this.#parts[7];
  }
  set port(value: unknown) {
    this.#set("port", value);
  }
  get pathname(): string {
    return this.#parts[8];
  }
  set pathname(value: unknown) {
    this.#set("pathname", value);
  }
  get search(): string {
    return this.#parts[9];
  }
  set search(value: unknown) {
    this.#set("search", value);
  }
  get hash(): string {
    return this.#parts[10];
  }
  set hash(value: unknown) {
    this.#set("hash", value);
  }
}
for (const name of [
  "href",
  "origin",
  "protocol",
  "username",
  "password",
  "host",
  "hostname",
  "port",
  "pathname",
  "search",
  "searchParams",
  "hash",
  "toString",
  "toJSON",
]) {
  const property = Object.getOwnPropertyDescriptor(URL.prototype, name)!;
  Object.defineProperty(URL.prototype, name, { ...property, enumerable: true });
}
