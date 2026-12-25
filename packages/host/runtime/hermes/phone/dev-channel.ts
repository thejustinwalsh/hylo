// The app's end of the connection to `hylo dev`: modules, files, the page's WebSocket and
// messages for the terminal. packages/bundler/src/phone-dev.ts is the other end.
// Not ./browser-state.ts, which needs the app: a worker uses this file too.
import { dataFolder } from "../../../blitz-dom/browser-state.ts";
import { native } from "../native.ts";
import { bytesOf } from "../apis/blob.ts";
import { requestBody, Response, setNetwork } from "../apis/fetch.ts";

export type FromApp =
  | { type: "hello"; worker: boolean }
  | { type: "module"; id: number; path: string }
  | { type: "fetch"; id: number; url: string; method: string; headers: [string, string][] }
  | { type: "socket"; id: number; url: string; protocols: string[] }
  | { type: "socket-send"; id: number; text: string }
  | { type: "socket-close"; id: number }
  | { type: "log"; error: boolean; text: string }
  | { type: "trace"; id: number; text: string }
  | { type: "loaded" }
  | { type: "failed"; message: string }
  | { type: "reload" }
  | { type: "bake"; key: string };
export interface DevPage {
  title: string;
  html: string;
  base: string;
  scripts: string[];
}
export type ToApp =
  | { type: "file"; name: string }
  | ({ type: "page" } & DevPage)
  | { type: "reply"; id: number; error?: string; status?: number; headers?: [string, string][] }
  | { type: "socket-open"; id: number }
  | { type: "socket-message"; id: number; text: string }
  | { type: "socket-close"; id: number };

const dev = native.dev!;
const replies = new Map<number, (message: ToApp & { type: "reply" }, body: Uint8Array) => void>();
const sockets = new Map<number, DevSocket>();
let nextId = 1;
let onStart: ((message: ToApp, body: Uint8Array<ArrayBuffer>) => void) | undefined;

export function send(message: FromApp, body: Uint8Array = new Uint8Array(0)): void {
  const head = new TextEncoder().encode(JSON.stringify(message));
  const bytes = new Uint8Array(8 + head.length + body.length);
  new Uint32Array(bytes.buffer, 0, 2).set([head.length, body.length]);
  bytes.set(head, 8);
  bytes.set(body, 8 + head.length);
  dev.send(bytes.buffer);
}

function receive(): void {
  for (;;) {
    const bytes = dev.receive();
    if (bytes === undefined) return;
    if (bytes === null) {
      clearInterval(polling);
      for (const reply of replies.values())
        reply({ type: "reply", id: 0, error: "hylo dev has ended" }, new Uint8Array(0));
      replies.clear();
      return;
    }
    const [head] = new Uint32Array(bytes, 0, 1) as unknown as [number];
    const message = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 8, head))) as ToApp;
    const body = new Uint8Array(bytes, 8 + head);
    if (message.type === "reply") {
      replies.get(message.id)?.(message, body);
      replies.delete(message.id);
    } else if ("id" in message) sockets.get(message.id)?.arrived(message);
    else onStart?.(message, body);
  }
}
let polling: ReturnType<typeof setInterval>;

/** Connects, and gives `start` the page and its files. */
export function connect(port: number, start?: typeof onStart): void {
  const reason = dev.connect(port);
  if (reason) throw new Error(`The app cannot reach hylo dev at port ${port}: ${reason}`);
  onStart = start;
  polling = setInterval(receive, 5);
  send({ type: "hello", worker: !start });
}

/** What a console call would print goes to the terminal too. */
export function forwardConsole(): void {
  const { print } = native;
  Object.assign(native, {
    print(error: boolean, text: string) {
      print(error, text);
      send({ type: "log", error, text });
    },
  });
}

function ask(
  message: FromApp & { id: number },
  body?: Uint8Array,
): Promise<{ status: number; headers: [string, string][]; body: Uint8Array<ArrayBuffer> }> {
  return new Promise((resolve, reject) => {
    replies.set(message.id, ({ error, status = 200, headers = [] }, bytes) => {
      if (error) reject(new Error(error));
      else resolve({ status, headers, body: bytes as Uint8Array<ArrayBuffer> });
    });
    send(message, body);
  });
}

/** A module of the dev server, as the text of Vite's transform for a module runner. */
export async function moduleText(path: string): Promise<string> {
  return new TextDecoder().decode((await ask({ type: "module", id: nextId++, path })).body);
}

/** An error's stack with the lines of the source files, and without those of the app itself. */
export async function trace(text: string): Promise<string> {
  return new TextDecoder().decode((await ask({ type: "trace", id: nextId++, text })).body);
}

/** A worker can start from a script in a Blob, which only the thread that made it has. */
export function shareTexts(): void {
  const { createObjectURL } = URL;
  Object.assign(URL, {
    createObjectURL(blob: Blob) {
      const address = createObjectURL(blob);
      if (!/^(?:image|audio|video|font|model)\//.test(blob.type))
        dev.share(address, new TextDecoder().decode(bytesOf(blob)));
      return address;
    },
  });
}

/** Where the app keeps the document of the dev server. phone-compile.ts writes hyloDevApp. */
export const devFolder = (): string =>
  dataFolder((globalThis as unknown as { hyloDevApp: { id: string } }).hyloDevApp.id) + "/dev";

/** Requests to the dev server go through the connection. */
export function useNetwork(base: string): void {
  const { origin } = new URL(base);
  // The document is in a folder of the phone, and so is what the page finds from document.baseURI.
  const own = `file://${encodeURI(devFolder())}/`;
  setNetwork((request) => {
    const { method, headers } = request;
    const url = request.url.startsWith(own) ? base + request.url.slice(own.length) : request.url;
    if (new URL(url).origin !== origin) return undefined;
    return ask(
      { type: "fetch", id: nextId++, url, method, headers: [...headers] },
      requestBody(request) ?? undefined,
    ).then(({ status, headers, body }) => {
      const none = [204, 205, 304].includes(status);
      return new Response(none ? null : body, { status, headers });
    });
  });
}

/** As much of WebSocket as Vite's client uses: text to and from the dev server. */
export class DevSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  /** Hears each message before Vite's client. */
  static onMessage: (text: string) => void = () => {};
  readyState = 0;
  readonly url: string;
  #id = nextId++;
  constructor(url: string | URL, protocols: string | string[] = []) {
    super();
    this.url = String(url);
    sockets.set(this.#id, this);
    send({ type: "socket", id: this.#id, url: this.url, protocols: [protocols].flat() });
  }
  send(text: string): void {
    send({ type: "socket-send", id: this.#id, text: String(text) });
  }
  close(): void {
    this.readyState = 2;
    send({ type: "socket-close", id: this.#id });
  }
  arrived(message: ToApp): void {
    if (message.type === "socket-open") {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    } else if (message.type === "socket-message") {
      DevSocket.onMessage(message.text);
      this.dispatchEvent(Object.assign(new Event("message"), { data: message.text }));
    } else {
      this.readyState = 3;
      sockets.delete(this.#id);
      this.dispatchEvent(Object.assign(new Event("close"), { wasClean: true }));
    }
  }
}
