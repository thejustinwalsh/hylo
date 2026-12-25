// Headers, Request, Response, and a fetch that reads the app's own files,
// blob: and data: addresses. network.ts gets the others. A body is bytes in memory, or a stream of them.
import { native } from "../native.ts";
import { Blob, blobAt, bytesOf } from "./blob.ts";
import { AbortSignal, DOMException, onAbort } from "./events.ts";
import { FormData, packForm, readForm } from "./form-data.ts";
import { boxed, isDisturbed, readAll, ReadableStream, streamFrom } from "./streams.ts";
import { URL, URLSearchParams } from "./url.ts";

const token = /^[!#$%&'*+\-.^_`|~\dA-Za-z]+$/;
/** A ByteString: each character is one byte. */
function byteString(value: unknown): string {
  const text = String(value);
  if (/[^\0-\xff]/.test(text)) throw new TypeError("A header has a character above U+00FF");
  return text;
}
function nameOf(value: unknown): string {
  const name = byteString(value);
  if (!token.test(name)) throw new TypeError(`"${name}" is not the name of a header`);
  return name.toLowerCase();
}
function valueOf(value: unknown): string {
  const text = byteString(value).replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, "");
  if (/[\0\n\r]/.test(text)) throw new TypeError("A header's value has a line break or a null");
  return text;
}
let lock: (headers: Headers) => Headers;
export class Headers {
  #list: [string, string][] = [];
  #locked = false;
  static {
    lock = (headers) => {
      headers.#locked = true;
      return headers;
    };
  }
  constructor(init?: unknown) {
    if (init === undefined) return;
    if ((typeof init !== "object" && typeof init !== "function") || init === null)
      throw new TypeError("Headers needs an object or a list of pairs");
    const iterate = (init as Iterable<unknown>)[Symbol.iterator];
    if (iterate !== undefined && iterate !== null) {
      if (typeof iterate !== "function") throw new TypeError("Headers needs a list of pairs");
      for (const pair of init as Iterable<Iterable<unknown>>) {
        const entry = typeof pair === "object" && pair !== null ? [...pair] : [];
        if (entry.length !== 2) throw new TypeError("Headers needs pairs of a name and a value");
        this.append(entry[0], entry[1]);
      }
      return;
    }
    const record = new Map<string, string>();
    for (const key of Reflect.ownKeys(init)) {
      if (!Reflect.getOwnPropertyDescriptor(init, key)?.enumerable) continue;
      if (typeof key === "symbol") throw new TypeError("A header's name cannot be a symbol");
      record.set(byteString(key), byteString((init as Record<string, unknown>)[key]));
    }
    for (const [name, value] of record) this.append(name, value);
  }
  #change(): void {
    if (this.#locked) throw new TypeError("These headers cannot be changed");
  }
  append(name: unknown, value: unknown): void {
    if (arguments.length < 2) throw new TypeError("append needs a name and a value");
    const entry: [string, string] = [nameOf(name), valueOf(value)];
    this.#change();
    this.#list.push(entry);
  }
  set(name: unknown, value: unknown): void {
    if (arguments.length < 2) throw new TypeError("set needs a name and a value");
    const entry: [string, string] = [nameOf(name), valueOf(value)];
    this.#change();
    const first = this.#list.findIndex(([other]) => other === entry[0]);
    if (first < 0) this.#list.push(entry);
    else {
      this.#list[first] = entry;
      this.#list = this.#list.filter(([other], index) => other !== entry[0] || index === first);
    }
  }
  delete(name: unknown): void {
    if (arguments.length < 1) throw new TypeError("delete needs a name");
    const key = nameOf(name);
    this.#change();
    this.#list = this.#list.filter(([other]) => other !== key);
  }
  get(name: unknown): string | null {
    if (arguments.length < 1) throw new TypeError("get needs a name");
    const key = nameOf(name);
    const values = this.#list.filter(([other]) => other === key).map(([, value]) => value);
    return values.length ? values.join(", ") : null;
  }
  has(name: unknown): boolean {
    if (arguments.length < 1) throw new TypeError("has needs a name");
    const key = nameOf(name);
    return this.#list.some(([other]) => other === key);
  }
  getSetCookie(): string[] {
    return this.#list.filter(([name]) => name === "set-cookie").map(([, value]) => value);
  }
  #sorted(): [string, string][] {
    return [...new Set(this.#list.map(([name]) => name))]
      .sort((a, b) => (a < b ? -1 : 1))
      .flatMap((name): [string, string][] =>
        name === "set-cookie"
          ? this.getSetCookie().map((value) => [name, value])
          : [[name, this.get(name)!]],
      );
  }
  *entries(): IterableIterator<[string, string]> {
    for (let index = 0, list; (list = this.#sorted()), index < list.length; index++)
      yield list[index]!;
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
  forEach(call: (value: string, name: string, headers: Headers) => void, self?: unknown): void {
    if (typeof call !== "function") throw new TypeError("forEach needs a function");
    for (const [name, value] of this) call.call(self, value, name, this);
  }
  get [Symbol.toStringTag]() {
    return "Headers";
  }
}

/** The most that arrayBuffer, text and the like hold of a response that has not arrived yet. */
const mostBytes = 512 * 2 ** 20;
/** What a body holds, and the content type that it implies. The bytes are a copy. */
function pack(body: unknown): [holds: Uint8Array<ArrayBuffer> | ReadableStream, type?: string] {
  if (body instanceof ReadableStream) {
    if (body.locked || isDisturbed(body))
      throw new TypeError("The body's stream was read already or has a reader");
    return [body];
  }
  if (body instanceof Blob) return [bytesOf(body).slice(), body.type];
  if (body instanceof FormData) return packForm(body);
  if (body instanceof URLSearchParams)
    return [bytesOf(String(body)), "application/x-www-form-urlencoded;charset=UTF-8"];
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return [bytesOf(body)];
  return [bytesOf(String(body)), "text/plain;charset=UTF-8"];
}
let bodyOf: (from: Body) => Uint8Array<ArrayBuffer> | null;
let copyBody: (from: Body) => Uint8Array<ArrayBuffer> | ReadableStream | null;
/** Moves the body of a request into another one that is made from it. */
let moveBody: (from: Body) => Uint8Array<ArrayBuffer> | ReadableStream | null;
class Body {
  readonly headers: Headers;
  /** The whole body, until somebody reads it. */
  #bytes: Uint8Array<ArrayBuffer> | null = null;
  #stream: ReadableStream | null = null;
  #used = false;
  static {
    bodyOf = (from) => from.#bytes;
    copyBody = (from) => {
      if (from.#bytes && !from.bodyUsed) return from.#bytes.slice();
      if (!from.#stream) return null;
      const [own, other] = from.#stream.tee();
      from.#stream = own;
      return other;
    };
    moveBody = (from) => {
      const body = from.#bytes ?? from.#stream;
      if (!body) return null;
      from.#used = true;
      if (from.#stream && from.#bytes) void from.#stream.cancel();
      from.#bytes = null;
      return body;
    };
  }
  constructor(headers: Headers, body: unknown) {
    this.headers = headers;
    if (body === null || body === undefined) return;
    const [holds, type] = pack(body);
    if (holds instanceof ReadableStream) this.#stream = holds;
    else this.#bytes = holds;
    if (type && !headers.has("content-type")) headers.append("content-type", type);
  }
  /** Bytes in memory are one chunk of it, which is not copied. */
  get body(): ReadableStream | null {
    if (this.#used && !this.#stream) {
      // The stream of a body that was read has ended, and its reader stays.
      this.#stream = streamFrom(() => null);
      void this.#stream.getReader().cancel();
    } else if (this.#bytes && !this.#stream)
      this.#stream = streamFrom(
        () => {
          const bytes = this.#bytes;
          this.#bytes = null;
          return bytes?.length ? bytes : null;
        },
        () => (this.#bytes = null),
      );
    return this.#stream;
  }
  get bodyUsed(): boolean {
    return this.#used || (this.#stream !== null && isDisturbed(this.#stream));
  }
  async #take(): Promise<{ bytes: Uint8Array<ArrayBuffer> }> {
    if (this.bodyUsed) throw new TypeError("The body was already read");
    if (this.#stream?.locked) throw new TypeError("The body's stream has a reader");
    const [bytes, stream] = [this.#bytes, this.#stream];
    if (!bytes && !stream) return boxed(new Uint8Array(0));
    this.#used = true;
    this.#bytes = null;
    if (!bytes) return readAll(stream!, mostBytes);
    void stream?.cancel();
    return boxed(bytes);
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    const { bytes } = await this.#take();
    return bytes.length === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
  }
  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return (await this.#take()).bytes;
  }
  async blob(): Promise<Blob> {
    return new Blob([(await this.#take()).bytes], { type: this.headers.get("content-type") ?? "" });
  }
  async text(): Promise<string> {
    return new TextDecoder("utf-8").decode((await this.#take()).bytes);
  }
  async json(): Promise<unknown> {
    return JSON.parse(await this.text());
  }
  async formData(): Promise<FormData> {
    return readForm((await this.#take()).bytes, this.headers.get("content-type"));
  }
}

interface ResponseInit {
  status?: number;
  statusText?: string;
  headers?: unknown;
}
const extra = new WeakMap<Response, { type: string; url: string; redirected: boolean }>();
const redirects = [301, 302, 303, 307, 308];
export class Response extends Body {
  readonly status: number;
  readonly statusText: string;
  constructor(body?: unknown, init?: ResponseInit | null) {
    const status = init?.status === undefined ? 200 : Number(init.status) & 0xffff;
    if (status < 200 || status > 599)
      throw new RangeError(`${status} is not a status from 200 to 599`);
    const statusText = init?.statusText === undefined ? "" : byteString(init.statusText);
    if (/[^\t -~\x80-\xff]/.test(statusText))
      throw new TypeError("The status text has a control character");
    if (body !== null && body !== undefined && [204, 205, 304].includes(status))
      throw new TypeError(`A response with the status ${status} has no body`);
    super(new Headers(init?.headers), body);
    this.status = status;
    this.statusText = statusText;
  }
  get ok(): boolean {
    return this.status >= 200 && this.status < 300;
  }
  get type(): string {
    return extra.get(this)?.type ?? "default";
  }
  get url(): string {
    return extra.get(this)?.url ?? "";
  }
  get redirected(): boolean {
    return extra.get(this)?.redirected ?? false;
  }
  clone(): Response {
    if (this.bodyUsed) throw new TypeError("The body was already read");
    const copy = new Response(null, {
      status: this.status || 200,
      statusText: this.statusText,
      headers: this.headers,
    });
    if (this.body?.locked) throw new TypeError("The body's stream has a reader");
    const body = copyBody(this);
    const type = copy.headers.has("content-type");
    const response = body ? new Response(body, copy) : copy;
    if (!type) response.headers.delete("content-type");
    return make(response, this.type, this.url, this.status, this.redirected);
  }
  static error(): Response {
    const response = make(new Response(), "error", "", 0);
    lock(response.headers);
    return response;
  }
  static json(data: unknown, init?: ResponseInit): Response {
    const text = JSON.stringify(data);
    if (text === undefined) throw new TypeError("Response.json: the value has no JSON");
    const headers = new Headers(init?.headers);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
    return new Response(text, { ...pick(init), headers });
  }
  static redirect(url: unknown, status = 302): Response {
    const { href } = new URL(url, base());
    if (!redirects.includes(status))
      throw new RangeError(`${status} is not the status of a redirect`);
    const response = new Response(null, { status, headers: { location: href } });
    lock(response.headers);
    return response;
  }
  get [Symbol.toStringTag]() {
    return "Response";
  }
}
const pick = (init?: ResponseInit) => ({
  ...(init?.status !== undefined && { status: init.status }),
  ...(init?.statusText !== undefined && { statusText: init.statusText }),
});
function make(
  response: Response,
  type: string,
  url: string,
  status = response.status,
  redirected = false,
): Response {
  extra.set(response, { type, url, redirected });
  if (status !== response.status) Object.defineProperty(response, "status", { value: status });
  return response;
}

interface RequestInit {
  method?: string;
  headers?: unknown;
  body?: unknown;
  signal?: AbortSignal | null;
  [option: string]: unknown;
}
/** The document's address, which μBrowser puts in location. */
const base = () => (globalThis as { location?: { href?: string } }).location?.href;
export class Request extends Body {
  readonly url: string;
  readonly method: string;
  readonly signal: AbortSignal;
  readonly mode: string;
  readonly credentials: string;
  readonly cache: string;
  readonly redirect: string;
  constructor(input: unknown, init: RequestInit = {}) {
    if (arguments.length === 0) throw new TypeError("Request needs an address");
    const from = input instanceof Request ? input : undefined;
    const { href, username, password } = new URL(
      from ? from.url : input,
      from ? undefined : base(),
    );
    if (username || password) throw new TypeError("An address with a password cannot be requested");
    const method = String(init.method ?? from?.method ?? "GET");
    const upper = method.toUpperCase();
    if (!token.test(method) || ["CONNECT", "TRACE", "TRACK"].includes(upper))
      throw new TypeError(`"${method}" is not a method of fetch`);
    const known = ["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"].includes(upper)
      ? upper
      : method;
    if (init.body instanceof ReadableStream && init.duplex !== "half")
      throw new TypeError('A request with a stream needs the option duplex: "half"');
    if (from?.bodyUsed && !init.body) throw new TypeError("The body was already read");
    if (from?.body?.locked && !init.body) throw new TypeError("The body's stream has a reader");
    const pickOne = (name: string, otherwise: string, ...values: string[]) => {
      const value = init[name] === undefined ? from?.[name as "mode"] : String(init[name]);
      if (value !== undefined && !values.includes(value))
        throw new TypeError(`"${value}" is not a value of ${name}`);
      return value ?? otherwise;
    };
    const mode = pickOne("mode", "cors", "cors", "no-cors", "same-origin");
    const credentials = pickOne("credentials", "same-origin", "same-origin", "include", "omit");
    const cache = pickOne(
      ...(["cache", "default", "default", "no-store", "reload", "no-cache"] as const),
      ...["force-cache", "only-if-cached"],
    );
    const redirect = pickOne("redirect", "follow", "follow", "error", "manual");
    if (init.duplex !== undefined && init.duplex !== "half")
      throw new TypeError(`"${init.duplex as string}" is not a value of duplex`);
    // An error above must leave the other request's body as it is.
    const headers = new Headers(init.headers ?? from?.headers);
    const own = init.body ?? null;
    const isEmpty = known === "GET" || known === "HEAD";
    if (isEmpty && (own !== null || from?.body))
      throw new TypeError(`A ${known} request has no body`);
    const body = own ?? (from ? moveBody(from) : null);
    super(headers, body);
    this.url = href;
    this.method = known;
    this.signal = init.signal ?? from?.signal ?? AbortSignal.any([]);
    this.mode = mode;
    this.credentials = credentials;
    this.cache = cache;
    this.redirect = redirect;
  }
  get duplex(): string {
    return "half";
  }
  clone(): Request {
    if (this.bodyUsed) throw new TypeError("The body was already read");
    if (this.body?.locked) throw new TypeError("The body's stream has a reader");
    const body = copyBody(this);
    return new Request(this.url, { ...options(this), ...(body && { body, duplex: "half" }) });
  }
  get [Symbol.toStringTag]() {
    return "Request";
  }
}

const options = ({ method, headers, signal, mode, credentials, cache, redirect }: Request) => ({
  ...{ method, headers, signal, mode, credentials, cache, redirect },
});

const types: Record<string, string> = {
  avif: "image/avif",
  bin: "application/octet-stream",
  css: "text/css;charset=utf-8",
  gif: "image/gif",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  html: "text/html;charset=utf-8",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript;charset=utf-8",
  json: "application/json;charset=utf-8",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  png: "image/png",
  svg: "image/svg+xml",
  ttf: "font/ttf",
  txt: "text/plain;charset=utf-8",
  wasm: "application/wasm",
  wav: "audio/wav",
  webp: "image/webp",
  woff2: "font/woff2",
};
function readFile(url: URL): Response {
  const path = decodeURIComponent(url.pathname);
  const folder = native.files();
  // The URL parser resolved "..", but not one that is written with %2f.
  if (!folder || path.split("/").includes("..") || !path.startsWith(folder.replace(/\/*$/, "/")))
    throw new TypeError(`fetch: ${path} is outside the app's files`);
  const bytes = native.readFile(path);
  if (!bytes) throw new TypeError(`fetch: the app has no file ${path}`);
  const type =
    types[/\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? ""] ?? "application/octet-stream";
  return new Response(bytes, { headers: { "content-type": type } });
}
function readData(url: URL): Response {
  const [, type, base64, data] = /^data:([^,]*?)(;\s*base64\s*)?,([^#]*)/i.exec(url.href) ?? [];
  if (data === undefined) throw new TypeError("fetch: a data: address needs a comma");
  // Percent-decoding gives bytes, not text.
  const text = data.replace(/%([\da-f]{2})/gi, (_, code: string) =>
    String.fromCharCode(parseInt(code, 16)),
  );
  let binary = text;
  if (base64) {
    try {
      binary = atob(text);
    } catch {
      throw new TypeError("fetch: a data: address has invalid base64");
    }
  }
  const mime = type!.startsWith(";") ? "text/plain" + type : type || "text/plain;charset=US-ASCII";
  return new Response(
    Uint8Array.from(binary, (char) => char.charCodeAt(0)),
    { headers: { "content-type": mime } },
  );
}
let network: ((request: Request) => Promise<Response> | undefined) | undefined;
/** Who answers requests first. Without an answer, a request can only read the app's own files. */
export function setNetwork(answer: typeof network): void {
  network = answer;
}
function read(request: Request): Response {
  const url = new URL(request.url);
  if (request.method !== "GET" && request.method !== "HEAD")
    throw new TypeError(`fetch: an app's file cannot be the target of ${request.method}`);
  if (url.protocol === "file:") return readFile(url);
  if (url.protocol === "data:") return readData(url);
  if (url.protocol === "blob:") {
    const blob = blobAt(url.href);
    if (!blob) throw new TypeError(`fetch: ${url.href} was revoked or never made`);
    return new Response(blob);
  }
  throw new TypeError(`fetch: ${url.href} has a scheme that an app cannot get.`);
}
let remote: (request: Request) => Promise<Response>;
/** Who gets http: and https: addresses. */
export function setRemote(get: typeof remote): void {
  remote = get;
}
/** The response of a server. */
export function answered(response: Response, url: string, redirected: boolean): Response {
  lock(response.headers);
  return make(response, "basic", url.split("#")[0]!, response.status, redirected);
}
export async function fetch(input: unknown, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  request.signal.throwIfAborted();
  const given = await network?.(request);
  if (!given && /^https?:/.test(request.url)) return remote(request);
  const response = given ?? read(request);
  request.signal.throwIfAborted();
  // The result comes in a later turn, so an abort can still arrive.
  await new Promise<void>((resolve, reject) => {
    const forget = onAbort(request.signal, () => reject(request.signal.reason));
    setTimeout(() => {
      forget();
      resolve();
    }, 0);
  });
  return make(response, "basic", request.url);
}
/** The bytes that a request sends, for setNetwork's function. */
export const requestBody = (request: Request): Uint8Array<ArrayBuffer> | null => bodyOf(request);
export { DOMException };
