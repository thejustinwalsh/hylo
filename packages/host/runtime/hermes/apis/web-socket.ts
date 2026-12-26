// WebSocket on a connection of the system. stream-js.h has the frames, and here is what a page
// sees of them: https://websockets.spec.whatwg.org.
import { native } from "../native.ts";
import { Blob, bytesOf } from "./blob.ts";
import { crypto } from "./crypto.ts";
import {
  CloseEvent,
  DOMException,
  Event,
  EventTarget,
  MessageEvent,
} from "./events.ts";
import { getEventAttributeValue, setEventAttributeValue } from "event-target-shim";
import { refusal } from "../../../workers/allowed-hosts.ts";
import { originFor } from "../../../workers/web-address.ts";
import { waiting } from "./network.ts";
import { clearTimeout, setTimeout } from "./timers.ts";
import { URL } from "./url.ts";

const { net } = native;
const enum Heard {
  Head,
  Text,
  Binary,
  Sent,
  Closing,
  End,
}
/** How long the server may take for its answer, and for its part of the end. */
const patience = { open: 60_000, close: 10_000 };

function sha1(text: string): Uint8Array {
  const length = text.length;
  const bytes = new Uint8Array((((length + 8) >> 6) + 1) * 64);
  for (let index = 0; index < length; index++) bytes[index] = text.charCodeAt(index);
  bytes[length] = 0x80;
  const view = new DataView(bytes.buffer);
  view.setUint32(bytes.length - 4, length * 8);
  const hash = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const turn = (value: number, by: number) => (value << by) | (value >>> (32 - by));
  const words: number[] = [];
  for (let start = 0; start < bytes.length; start += 64) {
    let [a, b, c, d, e] = hash as [number, number, number, number, number];
    for (let index = 0; index < 80; index++) {
      words[index] =
        index < 16
          ? view.getInt32(start + index * 4)
          : turn(
              words[index - 3]! ^ words[index - 8]! ^ words[index - 14]! ^ words[index - 16]!,
              1,
            );
      const [mix, add] =
        index < 20
          ? [(b & c) | (~b & d), 0x5a827999]
          : index < 40
            ? [b ^ c ^ d, 0x6ed9eba1]
            : index < 60
              ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc]
              : [b ^ c ^ d, 0xca62c1d6];
      const next = (turn(a, 5) + mix + e + add + words[index]!) | 0;
      [a, b, c, d, e] = [next, a, turn(b, 30), c, d];
    }
    [a, b, c, d, e].forEach((value, index) => (hash[index] = (hash[index]! + value) | 0));
  }
  const result = new Uint8Array(20);
  hash.forEach((value, index) => new DataView(result.buffer).setInt32(index * 4, value));
  return result;
}
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** What is wrong with the server's answer, or the protocol that it chose. */
function answer(head: string, key: string, wanted: string[]): { wrong: string } | { protocol: string } {
  const [first, ...lines] = head.trimEnd().split("\r\n") as [string, ...string[]];
  const status = /^HTTP\/1\.\d (\d{3})/.exec(first)?.[1];
  if (status !== "101")
    return { wrong: status ? `the server answered with ${status}` : "the answer is not HTTP" };
  const headers = new Map<string, string>();
  for (const line of lines) {
    const at = line.indexOf(":");
    const name = line.slice(0, at).toLowerCase();
    const value = line.slice(at + 1).trim();
    headers.set(name, headers.has(name) ? `${headers.get(name)}, ${value}` : value);
  }
  const get = (name: string) => headers.get(name) ?? "";
  if (get("upgrade").toLowerCase() !== "websocket" || !/(^|,)\s*upgrade\s*(,|$)/i.test(get("connection")))
    return { wrong: "the server did not change to a WebSocket" };
  if (get("sec-websocket-accept") !== base64(sha1(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")))
    return { wrong: "the server's Sec-WebSocket-Accept is wrong" };
  if (get("sec-websocket-extensions"))
    return { wrong: "the server chose an extension that nobody asked for" };
  const protocol = get("sec-websocket-protocol");
  if (headers.has("sec-websocket-protocol") ? !wanted.includes(protocol) : wanted.length)
    return { wrong: protocol ? `nobody asked for the protocol ${protocol}` : "the server chose no protocol" };
  return { protocol };
}

const states = { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 } as const;
type Handler<Kind> = ((event: Kind) => unknown) | null;

export class WebSocket extends (EventTarget as unknown as typeof globalThis.EventTarget) {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  declare readonly CONNECTING: 0;
  declare readonly OPEN: 1;
  declare readonly CLOSING: 2;
  declare readonly CLOSED: 3;
  readonly #url: URL;
  readonly #wanted: string[];
  readonly #key = base64(crypto.getRandomValues(new Uint8Array(16)));
  #state = 0;
  #opened = false;
  #protocol = "";
  #buffered = 0;
  #binaryType: "blob" | "arraybuffer" = "blob";
  /** The connection ends when the keeper is garbage. */
  #connection: [id: number, keeper: object] | undefined;
  #timer: number | undefined;

  constructor(address: string | URL, protocols: string | string[] = []) {
    super();
    if (arguments.length === 0) throw new TypeError("WebSocket needs an address");
    const problem = (reason: string) =>
      new DOMException(`WebSocket: "${String(address)}" ${reason}`, "SyntaxError");
    let url: URL;
    try {
      url = new URL(
        String(address),
        (globalThis as { location?: { href?: string } }).location?.href,
      );
    } catch {
      throw problem("is no address");
    }
    if (/^https?:$/.test(url.protocol)) url = new URL(url.href.replace(/^http/, "ws"));
    if (!/^wss?:$/.test(url.protocol)) throw problem("has a scheme other than wss:");
    if (url.href.includes("#")) throw problem("has a part after #");
    const wanted = (typeof protocols === "object" && protocols !== null ? [...protocols] : [protocols]).map(String);
    const taken = new Set<string>();
    for (const name of wanted) {
      if (!/^[!#$%&'*+\-.^\w`|~]+$/.test(name) || taken.has(name))
        throw new DOMException(`WebSocket: the protocol "${name}" is wrong or there twice`, "SyntaxError");
      taken.add(name);
    }
    if (url.protocol === "ws:" && !net.plain)
      throw new DOMException(
        `WebSocket: ${url.href} is not encrypted, and a phone app gets only wss addresses.`,
        "SecurityError",
      );
    const reason = net.refusal() ? "" : refusal(url);
    if (reason) throw new DOMException(`WebSocket: ${url.href} failed: ${reason}`, "SecurityError");
    this.#url = url;
    this.#wanted = wanted;
    const none = net.refusal();
    if (none)
      setTimeout(() =>
        this.#fail(`it needs the network, and ${none}. Build it without --no-network (network: false)`),
      );
    else this.#connect();
  }
  #connect(): void {
    const { protocol, hostname, host, port, pathname, search, username, password } = this.#url;
    const encrypted = protocol === "wss:";
    const lines = [
      `GET ${pathname}${search} HTTP/1.1`,
      `Host: ${host}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${this.#key}`,
      "Sec-WebSocket-Version: 13",
      `User-Agent: ${navigator.userAgent}`,
    ];
    const origin = originFor(this.#url.href);
    if (origin) lines.push(`Origin: ${origin}`);
    if (this.#wanted.length) lines.push(`Sec-WebSocket-Protocol: ${this.#wanted.join(", ")}`);
    if (username || password) {
      const secret = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`;
      lines.push(`Authorization: Basic ${base64(new TextEncoder().encode(secret))}`);
    }
    this.#connection = net.connect(
      hostname.replace(/^\[|\]$/g, ""),
      Number(port) || (encrypted ? 443 : 80),
      encrypted,
      lines.join("\r\n") + "\r\n\r\n",
    );
    // This also keeps the object while it can still get an event.
    const [id] = this.#connection;
    waiting.set(id, () => this.#hear(id));
    this.#timer = setTimeout(() => this.#fail("the server gave no answer"), patience.open);
  }
  #hear(id: number): void {
    const [kind, value, text] = net.hear(id) ?? [];
    if (kind === Heard.Head) {
      if (this.#state !== 0) return;
      const found = answer(text!, this.#key, this.#wanted);
      if ("wrong" in found) return this.#fail(found.wrong);
      clearTimeout(this.#timer);
      this.#protocol = found.protocol;
      this.#state = 1;
      this.#opened = true;
      this.dispatchEvent(new Event("open") as never);
    } else if (kind === Heard.Text || kind === Heard.Binary) {
      if (this.#state !== 1) return;
      const data =
        kind === Heard.Binary && this.#binaryType === "blob" ? new Blob([value as ArrayBuffer]) : value;
      this.dispatchEvent(new MessageEvent("message", { data, origin: this.#url.origin }) as never);
    } else if (kind === Heard.Sent) {
      this.#buffered -= value as number;
    } else if (kind === Heard.Closing) this.#end(value as number, text!, true);
    else if (kind === Heard.End) {
      // After an end that both sides wanted, or a loss of the connection, there is no error.
      if (this.#state === 0 || text) this.#fail(text || "the server ended the connection");
      else this.#end(1006, "", false);
    }
  }
  #fail(reason: string): void {
    if (this.#state === 3) return;
    // Without a name and a password.
    const { protocol, host, pathname, search } = this.#url;
    console.error(`WebSocket: ${protocol}//${host}${pathname}${search} failed: ${reason}`);
    this.#end(1006, "", false, true);
  }
  #end(code: number, reason: string, wasClean: boolean, failed = false): void {
    if (this.#state === 3) return;
    this.#state = 3;
    clearTimeout(this.#timer);
    if (this.#connection) {
      const [id] = this.#connection;
      waiting.delete(id);
      net.leave(id, !this.#opened);
    }
    if (failed) this.dispatchEvent(new Event("error") as never);
    this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean }) as never);
  }

  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (arguments.length === 0) throw new TypeError("send needs data");
    if (this.#state === 0)
      throw new DOMException("WebSocket: send works after the open event", "InvalidStateError");
    const isBinary = data instanceof Blob || data instanceof ArrayBuffer || ArrayBuffer.isView(data);
    // The text is made even when nobody gets it, because that can throw.
    const text = isBinary ? "" : String(data);
    const bytes = isBinary ? bytesOf(data) : undefined;
    this.#buffered += bytes ? bytes.length : lengthOf(text);
    if (this.#state === 1) net.say(this.#connection![0], bytes ? 2 : 1, bytes ? bytes.buffer : text);
  }
  close(code?: number, reason = ""): void {
    const number = code === undefined ? undefined : Math.min(65535, Math.max(0, Math.round(Number(code)))) || 0;
    if (number !== undefined && number !== 1000 && !(number >= 3000 && number <= 4999))
      throw new DOMException(
        `WebSocket: the close code ${number} is not 1000 or 3000 to 4999`,
        "InvalidAccessError",
      );
    const why = new TextEncoder().encode(String(reason));
    if (why.length > 123)
      throw new DOMException("WebSocket: the reason of a close is longer than 123 bytes", "SyntaxError");
    if (this.#state >= 2) return;
    const before = this.#state;
    this.#state = 2;
    clearTimeout(this.#timer);
    if (before === 0) {
      if (this.#connection) net.leave(this.#connection[0], true);
      setTimeout(() => this.#fail("the page closed it before it was open"));
      return;
    }
    const sent = number ?? (why.length ? 1000 : undefined);
    const bytes = new Uint8Array(sent === undefined ? 0 : 2 + why.length);
    if (sent !== undefined) {
      bytes.set([sent >> 8, sent & 255]);
      bytes.set(why, 2);
    }
    net.say(this.#connection![0], 8, bytes.buffer);
    this.#timer = setTimeout(() => this.#end(1006, "", false), patience.close);
  }

  get url(): string {
    return this.#url.href;
  }
  get readyState(): number {
    return this.#state;
  }
  get bufferedAmount(): number {
    return this.#buffered;
  }
  get protocol(): string {
    return this.#protocol;
  }
  get extensions(): string {
    return "";
  }
  get binaryType(): "blob" | "arraybuffer" {
    return this.#binaryType;
  }
  set binaryType(type) {
    if (type === "blob" || type === "arraybuffer") this.#binaryType = type;
  }
  declare onopen: Handler<globalThis.Event>;
  declare onmessage: Handler<globalThis.MessageEvent>;
  declare onerror: Handler<globalThis.Event>;
  declare onclose: Handler<globalThis.CloseEvent>;
  get [Symbol.toStringTag]() {
    return "WebSocket";
  }
}
for (const [name, value] of Object.entries(states))
  for (const owner of [WebSocket, WebSocket.prototype])
    Object.defineProperty(owner, name, { value, enumerable: true });
for (const type of ["open", "message", "error", "close"])
  Object.defineProperty(WebSocket.prototype, "on" + type, {
    configurable: true,
    enumerable: true,
    get(this: WebSocket) {
      return getEventAttributeValue(this as never, type as never);
    },
    set(this: WebSocket, listener) {
      setEventAttributeValue(this as never, type as never, listener as never);
    },
  });

/** How many bytes of UTF-8 a text has. */
function lengthOf(text: string): number {
  return new TextEncoder().encode(text).length;
}
