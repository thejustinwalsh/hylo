// Keeps the images and fonts that a page gets from the network on the disk, and asks the
// server again when its headers say so (RFC 9111). Each file has a slot, `0`, `1` and so on,
// which a later one can take: a phone app has no function that deletes a file.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refusal } from "../workers/allowed-hosts.ts";

interface Entry {
  slot: number;
  size: number;
  /** Counts the uses, so that the file with the smallest number goes first. */
  used: number;
  /** Until then the server need not be asked. Milliseconds since 1970. */
  fresh: number;
  /** Where the address led to, when it was a redirect. */
  from?: string;
  etag?: string;
  modified?: string;
}
type Bytes = Uint8Array<ArrayBuffer>;

const CACHE_LIMIT = 100 * 1024 * 1024;
const RESOURCE_LIMIT = 64 * 1024 * 1024;
/** The time before the second and last try after a connection failed. */
const RETRY = 1000;
const YEAR = 365 * 86_400_000;

class ResourceTooLarge extends RangeError {}

/** Count bytes after HTTP decoding as they arrive. The cache has a separate storage budget. */
export async function readResource(response: Response, limit: number): Promise<Bytes> {
  const reader = response.body?.getReader();
  let bytes = new Uint8Array(0);
  if (!reader) return bytes;
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, size);
      if (!(value instanceof Uint8Array)) {
        const error = new TypeError("The response must contain byte chunks");
        void reader.cancel(error).catch(() => {});
        throw error;
      }
      const needed = size + value.byteLength;
      if (needed > limit) {
        const error = new ResourceTooLarge(
          `The response exceeds the ${limit}-byte download limit.`,
        );
        void reader.cancel(error).catch(() => {});
        throw error;
      }
      if (needed > bytes.byteLength) {
        const grown = new Uint8Array(Math.min(limit, Math.max(needed, bytes.byteLength * 2)));
        grown.set(bytes);
        bytes = grown;
      }
      bytes.set(value, size);
      size = needed;
    }
  } finally {
    reader.releaseLock();
  }
}

/** How long the headers of a response allow its use, in milliseconds, or null for not at all. */
export function lifetime(headers: Headers, now: number): number | null {
  const control = (headers.get("cache-control") ?? "").toLowerCase();
  const has = (name: string) => new RegExp(`(?:^|[\\s,])${name}(?=$|[\\s,=])`).test(control);
  if (has("no-store") || headers.get("vary")?.includes("*")) return null;
  if (has("no-cache")) return 0;
  const time = (name: string) => Date.parse(headers.get(name) ?? "");
  const age = /(?:^|[\s,])max-age="?(\d+)/.exec(control)?.[1];
  const sent = time("date") || now;
  const modified = time("last-modified");
  let life = 0;
  if (age !== undefined) life = Number(age) * 1000;
  else if (headers.has("expires")) life = time("expires") - sent || 0;
  // What browsers do without a rule: a tenth of the time since the last change.
  else if (modified) life = (sent - modified) / 10;
  life -= (Number(headers.get("age")) || 0) * 1000;
  return Math.min(Math.max(life, 0), YEAR);
}

export class FileCache {
  readonly #folder: string | undefined;
  readonly #limit: number;
  readonly #resourceLimit: number;
  #entries: Map<string, Entry> | undefined;
  #uses = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** Without a folder it keeps nothing. */
  constructor(folder?: string, limit = CACHE_LIMIT, resourceLimit = RESOURCE_LIMIT) {
    this.#folder = folder;
    this.#limit = limit;
    this.#resourceLimit = resourceLimit;
  }
  get #index() {
    return join(this.#folder!, "index.json");
  }
  /** The files, when the page first needs one. */
  #open(): Map<string, Entry> {
    if (this.#entries) return this.#entries;
    this.#entries = new Map();
    if (!this.#folder) return this.#entries;
    try {
      if (existsSync(this.#index))
        this.#entries = new Map(
          Object.entries(JSON.parse(readFileSync(this.#index, "utf8")) as Record<string, Entry>),
        );
    } catch {
      // It is only a cache, and starts again.
    }
    for (const { used } of this.#entries.values()) this.#uses = Math.max(this.#uses, used);
    return this.#entries;
  }
  #changed() {
    this.#timer ??= setTimeout(() => this.save(), 500);
  }
  save(): void {
    if (this.#timer === undefined) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#write(this.#index, JSON.stringify(Object.fromEntries(this.#entries!)));
  }
  /** A crash or a full disk must not leave half a file. */
  #write(file: string, data: string | Uint8Array): boolean {
    try {
      mkdirSync(this.#folder!, { recursive: true });
      writeFileSync(file + ".new", data);
      renameSync(file + ".new", file);
      return true;
    } catch (error) {
      console.warn("A downloaded file was not kept:", String(error));
      return false;
    }
  }
  #path = (slot: number) => join(this.#folder!, String(slot));

  /** The file of this address, or undefined when its slot has another one or is damaged. */
  #read(url: string, { slot, size }: Entry): Bytes | undefined {
    try {
      const all = readFileSync(this.#path(slot)) as Uint8Array;
      const start = all.indexOf(10) + 1;
      if (all.length - start !== size || new TextDecoder().decode(all.subarray(0, start - 1)) !== url)
        return undefined;
      return all.slice(start) as Bytes;
    } catch {
      return undefined;
    }
  }
  #drop(url: string): void {
    const entry = this.#entries?.get(url);
    if (!entry) return;
    this.#entries!.delete(url);
    // The slot can stay empty for long.
    this.#write(this.#path(entry.slot), new Uint8Array());
    this.#changed();
  }
  #keep(url: string, bytes: Bytes, rest: Omit<Entry, "slot" | "size" | "used">): void {
    const entries = this.#open();
    // One large file must not push out all others.
    if (!bytes.length || bytes.length > this.#limit / 4) return this.#drop(url);
    const old = entries.get(url);
    let total = bytes.length;
    for (const [other, { size }] of entries) if (other !== url) total += size;
    const oldest = [...entries].filter(([other]) => other !== url).sort(([, a], [, b]) => a.used - b.used);
    for (const [other, { size }] of oldest) {
      if (total <= this.#limit) break;
      this.#drop(other);
      total -= size;
    }
    let slot = old?.slot;
    if (slot === undefined) {
      const taken = new Set([...entries.values()].map((entry) => entry.slot));
      for (slot = 0; taken.has(slot); ) slot++;
    }
    const head = new TextEncoder().encode(url + "\n");
    const all = new Uint8Array(head.length + bytes.length);
    all.set(head);
    all.set(bytes, head.length);
    if (!this.#write(this.#path(slot), all)) return this.#drop(url);
    entries.set(url, { slot, size: bytes.length, used: ++this.#uses, ...rest });
    this.#changed();
  }

  /**
   * The file at `url`. `get` asks the server with these headers, and `check` throws for an
   * answer that is no image or font. Without a connection an old file is better than none.
   */
  async load(
    url: string,
    get: (headers: Record<string, string>) => Promise<Response>,
    check: (response: Response, bytes: Bytes) => void,
  ): Promise<Bytes> {
    const entry = this.#open().get(url);
    // A newer version of the app can allow fewer hosts.
    const allowed = entry && [url, entry.from ?? url].every((each) => !refusal(new URL(each)));
    const bytes = allowed ? this.#read(url, entry) : undefined;
    if (!entry || !bytes) {
      const ask = async () => {
        const response = await get({});
        // An answer such as 404 is final, even when its page breaks off.
        const body = response.ok ? await readResource(response, this.#resourceLimit) : undefined;
        return [response, body] as const;
      };
      const [response, body] = await ask().catch(async (error: unknown) => {
        if (error instanceof ResourceTooLarge || refusal(new URL(url))) throw error;
        // On a phone a connection can break off, and an image element does not ask again.
        await new Promise((done) => setTimeout(done, RETRY));
        return ask();
      });
      return this.#take(url, response, check, body);
    }
    entry.used = ++this.#uses;
    this.#changed();
    if (Date.now() < entry.fresh) return bytes;
    const headers: Record<string, string> = {};
    if (entry.etag) headers["if-none-match"] = entry.etag;
    if (entry.modified) headers["if-modified-since"] = entry.modified;
    let response: Response;
    try {
      response = await get(headers);
      if (response.status !== 304 && response.status < 500)
        return await this.#take(url, response, check);
    } catch (error) {
      // The server said that the file is gone, or the download broke off.
      if (!this.#entries!.has(url)) throw error;
      return bytes;
    }
    if (response.status === 304) {
      const life = lifetime(response.headers, Date.now());
      if (life === null) this.#drop(url);
      else entry.fresh = Date.now() + life;
    }
    return bytes;
  }
  async #take(
    url: string,
    response: Response,
    check: (response: Response, bytes: Bytes) => void,
    body?: Bytes,
  ): Promise<Bytes> {
    if (!response.ok) {
      this.#drop(url);
      throw new Error(`${response.status} ${url}`);
    }
    const bytes = body ?? (await readResource(response, this.#resourceLimit));
    check(response, bytes);
    if (!this.#folder) return bytes;
    const { headers } = response;
    const life = lifetime(headers, Date.now());
    if (life === null) this.#drop(url);
    else {
      const [etag, modified] = [headers.get("etag"), headers.get("last-modified")];
      this.#keep(url, bytes, {
        fresh: Date.now() + life,
        ...(response.url && response.url !== url && { from: response.url }),
        ...(etag && { etag }),
        ...(modified && { modified }),
      });
    }
    return bytes;
  }
}
