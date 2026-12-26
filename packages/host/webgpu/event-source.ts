// Server-sent events over `fetch`, for the page and its workers. So the app's rules for
// addresses, hosts and redirects hold here too.
// https://html.spec.whatwg.org/multipage/server-sent-events.html

/** Until the server says otherwise, as in Chrome. */
const PAUSE = 3000;
type Handler = ((event: Event) => unknown) | null;

/** Splits the text of a stream into events. */
export class EventParser {
  lastEventId = "";
  readonly #emit: (type: string, data: string) => void;
  readonly #wait: (ms: number) => void;
  #rest = "";
  #cut = false;
  #data = "";
  #type = "";
  #id = "";
  constructor(emit: (type: string, data: string) => void, wait: (ms: number) => void) {
    this.#emit = emit;
    this.#wait = wait;
  }
  read(text: string): void {
    if (!text) return;
    // The line already ended with the carriage return of the last part.
    if (this.#cut && text[0] === "\n") text = text.slice(1);
    this.#cut = text.endsWith("\r");
    const lines = (this.#rest + text).split(/\r\n|\n|\r/);
    this.#rest = lines.pop()!;
    for (const line of lines) this.#line(line);
  }
  /** The connection ended. An event without its empty line does not count. */
  reset(): void {
    this.#rest = this.#data = this.#type = "";
    this.#cut = false;
    this.#id = this.lastEventId;
  }
  #line(line: string): void {
    if (line === "") return this.#dispatch();
    const [, name, value = ""] = /^([^:]*)(?:: ?([^]*))?$/.exec(line)!;
    if (name === "data") this.#data += value + "\n";
    else if (name === "event") this.#type = value;
    else if (name === "id" && !value.includes("\0")) this.#id = value;
    else if (name === "retry" && /^\d+$/.test(value)) this.#wait(Number(value));
  }
  #dispatch(): void {
    this.lastEventId = this.#id;
    const [type, data] = [this.#type || "message", this.#data.slice(0, -1)];
    const empty = this.#data === "";
    this.#data = this.#type = "";
    if (!empty) this.#emit(type, data);
  }
}

export class EventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly url: string;
  readonly withCredentials: boolean;
  readonly #handlers = new Map<string, Handler>();
  readonly #abort = new AbortController();
  #state: 0 | 1 | 2 = 0;
  #pause = PAUSE;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(address: string | URL, options: { withCredentials?: boolean } = {}) {
    super();
    const base = (globalThis as { location?: { href: string } }).location?.href;
    const url = URL.parse(String(address), base);
    if (!url) throw new DOMException(`"${String(address)}" is not an address`, "SyntaxError");
    this.url = url.href;
    this.withCredentials = !!options.withCredentials;
    void this.#run();
  }
  get readyState(): 0 | 1 | 2 {
    return this.#state;
  }
  close(): void {
    this.#state = 2;
    clearTimeout(this.#timer);
    this.#abort.abort();
  }
  get onopen(): Handler {
    return this.#handlers.get("open") ?? null;
  }
  set onopen(handler: Handler) {
    this.#handle("open", handler);
  }
  get onmessage(): Handler {
    return this.#handlers.get("message") ?? null;
  }
  set onmessage(handler: Handler) {
    this.#handle("message", handler);
  }
  get onerror(): Handler {
    return this.#handlers.get("error") ?? null;
  }
  set onerror(handler: Handler) {
    this.#handle("error", handler);
  }
  #handle(type: string, handler: Handler): void {
    // It keeps its place among the listeners when the page puts another one there.
    if (!this.#handlers.has(type))
      this.addEventListener(type, (event) => void this.#handlers.get(type)?.call(this, event));
    this.#handlers.set(type, typeof handler === "function" ? handler : null);
  }

  /** `close` can come from any of the page's listeners. */
  #isClosed = (): boolean => this.#state === 2;

  async #run(): Promise<void> {
    let origin = "";
    const parser = new EventParser(
      (type, data) => {
        const { lastEventId } = parser;
        if (!this.#isClosed())
          this.dispatchEvent(new MessageEvent(type, { data, origin, lastEventId }));
      },
      (ms) => (this.#pause = ms),
    );
    // The page has no listeners before the constructor returns.
    await undefined;
    while (!this.#isClosed()) {
      try {
        const response = await fetch(this.url, {
          credentials: this.withCredentials ? "include" : "same-origin",
          headers: {
            accept: "text/event-stream",
            "cache-control": "no-cache",
            ...(parser.lastEventId && { "last-event-id": parser.lastEventId }),
          },
          signal: this.#abort.signal,
        });
        const type = response.headers.get("content-type") ?? "";
        if (response.status !== 200 || !/^\s*text\/event-stream\s*(?:;|$)/i.test(type)) {
          console.error(
            `EventSource: ${this.url} answered with ${response.status} and "${type}", not with an event stream`,
          );
          return this.#fail();
        }
        if (this.#isClosed()) return;
        origin = new URL(response.url || this.url).origin;
        this.#state = 1;
        this.dispatchEvent(new Event("open"));
        const reader = response.body?.getReader();
        // It removes a byte order mark, and a letter can be in two parts of the stream.
        const decoder = new TextDecoder();
        while (reader && !this.#isClosed()) {
          const { done, value } = await reader.read();
          if (done) break;
          parser.read(decoder.decode(value, { stream: true }));
        }
      } catch {
        // The network failed, or `close` ended the request. The next try can work.
      }
      if (this.#isClosed()) return;
      parser.reset();
      this.#state = 0;
      this.dispatchEvent(new Event("error"));
      if (this.#isClosed()) return;
      await new Promise<void>((next) => (this.#timer = setTimeout(next, this.#pause)));
    }
  }
  /** The server gave an answer that no other try would change. */
  #fail(): void {
    if (this.#isClosed()) return;
    this.close();
    this.dispatchEvent(new Event("error"));
  }
}
