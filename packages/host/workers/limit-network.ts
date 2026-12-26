// Keeps fetch and WebSocket of Bun to the hosts that the build allows. It must run before any
// module that keeps one of them. A phone app checks this in its own fetch and WebSocket.
import { allowHosts, refusal } from "./allowed-hosts.ts";

const redirects = new Set([301, 302, 303, 307, 308]);

export function limitNetwork(hosts: readonly string[]): void {
  allowHosts(hosts);
  const system = globalThis.fetch;
  const check = (url: URL) => {
    const reason = refusal(url);
    if (reason) throw new TypeError(`fetch: ${url.href} failed: ${reason}`);
  };
  /** Bun would follow a redirect to any host, so this follows each one itself. */
  async function follow(request: Request): Promise<Response> {
    let url = new URL(request.url);
    let { method } = request;
    const { signal } = request;
    const headers = new Headers(request.headers);
    let body = request.body ? await request.arrayBuffer() : undefined;
    for (let count = 0; ; count++) {
      check(url);
      const init = { method, headers, signal, redirect: "manual", ...(body && { body }) } as const;
      const response = await system(url.href, init);
      const location = redirects.has(response.status) ? response.headers.get("location") : null;
      if (location === null || request.redirect === "manual") {
        if (count) Object.defineProperty(response, "redirected", { value: true });
        return response;
      }
      void response.body?.cancel();
      if (request.redirect === "error")
        throw new TypeError(`fetch: ${url.href} is a redirect, which this request does not allow`);
      if (count === 20) throw new TypeError(`fetch: ${request.url} has more than 20 redirects`);
      const next = new URL(location, url);
      if (!/^https?:$/.test(next.protocol))
        throw new TypeError(`fetch: ${url.href} redirects to ${next.protocol}`);
      if (
        (response.status === 303 && method !== "GET" && method !== "HEAD") ||
        (response.status < 303 && method === "POST")
      ) {
        method = "GET";
        body = undefined;
        for (const name of ["encoding", "language", "location", "type"])
          headers.delete("content-" + name);
      }
      // They are for the first server only.
      if (next.origin !== url.origin) for (const name of ["authorization", "cookie"]) headers.delete(name);
      url = next;
    }
  }
  const limited = async (input: string | URL | Request, init?: RequestInit) => {
    const address = input instanceof Request ? input.url : String(input);
    // The app's own files, and what is no address.
    if (!/^\s*https?:/i.test(address)) return system(input, init);
    return follow(new Request(input, init));
  };
  globalThis.fetch = Object.assign(limited, { preconnect() {} }) as typeof fetch;
  globalThis.WebSocket = class extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      const url = URL.parse(String(address), (globalThis as { location?: Location }).location?.href);
      const reason = url && refusal(url);
      if (reason) throw new DOMException(`WebSocket: ${url.href} failed: ${reason}`, "SecurityError");
      super(address, protocols);
    }
  };
}
