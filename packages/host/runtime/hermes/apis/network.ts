// fetch from an https address, on the system's HTTP client. The rules for redirects are here,
// so that they are the same on each system.
import { refusal } from "../../../workers/allowed-hosts.ts";
import { originFor } from "../../../workers/web-address.ts";
import { native, setTurn } from "../native.ts";
import { onAbort, type AbortSignal } from "./events.ts";
import { answered, Headers, type Request, Response, setRemote } from "./fetch.ts";
import { streamFrom } from "./streams.ts";
import { URL } from "./url.ts";

const { net } = native;

/** Who waits for something new of a request or a WebSocket. */
export const waiting = new Map<number, () => void>();

// What arrives gets a few milliseconds, and then a timer or a frame has its turn. A frame waits
// for the display, so with one part of a file for each a download would be slow.
const timers = globalThis.hyloTurn!;
const share = 3;
let since = 0;
setTurn(() => {
  if (!since || native.now() - since < share) {
    const id = net.changed();
    if (id !== undefined) {
      since ||= native.now();
      waiting.get(id)?.();
      return 0;
    }
  }
  since = 0;
  const wait = timers();
  return wait < 0 && waiting.size ? 1000 : wait;
});

type Head = [status: number, text: string, headers: string[]];
interface Transfer {
  readonly id: number;
  /** The download ends when this is garbage. */
  readonly keeper: object;
  /** Why the page ended it. */
  stopped?: { reason: unknown };
}
/** The next thing that arrives. An error becomes a TypeError, as in a browser. */
function arrival(from: Transfer, url: string): Promise<Head | ArrayBuffer | null> {
  const { id } = from;
  return new Promise((resolve, reject) => {
    const look = () => {
      if (!from.stopped) {
        const found = net.take(id);
        if (found === undefined) return waiting.set(id, look);
        waiting.delete(id);
        if (typeof found === "string") reject(new TypeError(`fetch: ${url} failed: ${found}`));
        else resolve(found);
      } else {
        waiting.delete(id);
        reject(from.stopped.reason);
      }
    };
    look();
  });
}
/** Ends the transfer at an abort. This keeps no hold of the response. */
function stopAt(signal: AbortSignal, transfer: Transfer): () => void {
  const { id } = transfer;
  return onAbort(signal, () => {
    transfer.stopped = { reason: signal.reason };
    net.abort(id);
    waiting.get(id)?.();
  });
}

// A browser sets these by itself, and so does the system.
const ownHeaders =
  /^(?:accept-encoding|connection|content-length|expect|host|keep-alive|te|trailer|transfer-encoding|upgrade)$/;
const redirects = new Set([301, 302, 303, 307, 308]);

function check(url: URL): void {
  const none = net.refusal();
  if (none)
    throw new TypeError(
      `fetch: ${url.href} needs the network, and ${none}. Build it without --no-network (network: false).`,
    );
  const reason = refusal(url);
  if (reason) throw new TypeError(`fetch: ${url.href} failed: ${reason}`);
  if (url.protocol === "https:" || (net.plain && url.protocol === "http:")) return;
  throw new TypeError(
    url.protocol === "http:"
      ? `fetch: ${url.href} is not encrypted, and a phone app gets only https addresses.`
      : `fetch: ${url.href} has a scheme that an app cannot get.`,
  );
}

async function get(request: Request): Promise<Response> {
  const { signal } = request;
  let url = new URL(request.url);
  let { method } = request;
  check(url);
  const headers = new Headers(request.headers);
  if (!headers.has("accept")) headers.set("accept", "*/*");
  if (!headers.has("user-agent")) headers.set("user-agent", navigator.userAgent);
  const origin = originFor(url.href, method);
  if (origin) headers.set("origin", origin);
  let body = request.body ? await request.arrayBuffer() : undefined;
  signal.throwIfAborted();
  for (let count = 0; ; count++) {
    const list: string[] = [];
    // Bytes have no type in the standard, and both systems would say that they are a form.
    if (body && !headers.has("content-type")) list.push("content-type", "application/octet-stream");
    for (const [name, value] of headers) if (!ownHeaders.test(name)) list.push(name, value);
    const [address] = url.href.split("#") as [string];
    const [id, keeper] = net.open(address, method, list, body);
    const transfer: Transfer = { id, keeper };
    const forget = stopAt(signal, transfer);
    let head: Head;
    try {
      head = (await arrival(transfer, address)) as Head;
      if (!head) throw new TypeError(`fetch: ${address} gave no answer`);
    } catch (error) {
      forget();
      throw error;
    }
    const [status, statusText, given] = head;
    const received = new Headers();
    for (let index = 0; index < given.length; index += 2)
      try {
        received.append(given[index], given[index + 1]);
      } catch {
        // A name or value that a browser would not take either.
      }
    const location = redirects.has(status) ? received.get("location") : null;
    const drop = () => {
      forget();
      net.abort(id);
    };
    if (location === null || request.redirect === "manual") {
      const isEmpty = method === "HEAD" || [204, 205, 304].includes(status);
      if (isEmpty) drop();
      const stream = isEmpty
        ? null
        : streamFrom(async () => {
            try {
              const part = (await arrival(transfer, address)) as ArrayBuffer | null;
              if (part) return new Uint8Array(part);
            } catch (error) {
              forget();
              throw error;
            }
            forget();
            return null;
          }, drop);
      return answered(
        new Response(stream, {
          status,
          statusText: statusText.replace(/[^\t -~\x80-\xff]/g, ""),
          headers: received,
        }),
        url.href,
        count > 0,
      );
    }
    drop();
    if (request.redirect === "error")
      throw new TypeError(`fetch: ${address} is a redirect, which this request does not allow`);
    if (count === 20) throw new TypeError(`fetch: ${request.url} has more than 20 redirects`);
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      throw new TypeError(`fetch: ${address} redirects to "${location}", which is no address`);
    }
    check(next);
    if (next.username || next.password)
      throw new TypeError(`fetch: ${address} redirects to an address with a password`);
    if (!next.hash) next.hash = url.hash;
    if (
      (status === 303 && method !== "GET" && method !== "HEAD") ||
      ((status === 301 || status === 302) && method === "POST")
    ) {
      method = "GET";
      body = undefined;
      for (const name of ["encoding", "language", "location", "type"])
        headers.delete("content-" + name);
    }
    // They are for the first server only.
    if (next.origin !== url.origin) {
      headers.delete("authorization");
      headers.delete("cookie");
    }
    url = next;
  }
}
setRemote(get);
