// Lets Bun's fetch and WebSocket name the game's web address as their origin, as a browser does.
// It must run before any module that keeps one of them. A phone app does this in its own.
import { originFor, webPage } from "./web-address.ts";

export function sendOrigin(): void {
  const system = globalThis.fetch;
  const named = async (input: string | URL | Request, init?: RequestInit) => {
    const address = input instanceof Request ? input.url : String(input);
    if (!/^\s*https?:/i.test(address)) return system(input, init);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const origin = originFor(address, method.toUpperCase());
    if (!origin) return system(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : []));
    headers.set("origin", origin);
    return system(input, { ...init, headers });
  };
  globalThis.fetch = Object.assign(named, { preconnect() {} }) as typeof fetch;
  globalThis.WebSocket = class extends WebSocket {
    constructor(address: string | URL, protocols: string | string[] = []) {
      if (!arguments.length) throw new TypeError("WebSocket needs an address");
      // Relative addresses use the location of the page or worker that opens the socket.
      const url = URL.parse(String(address), globalThis.location?.href ?? webPage());
      const href = url ? url.href.replace(/^http/, "ws") : String(address);
      const origin = /^wss?:/.test(href) ? originFor(href) : undefined;
      // Bun takes the headers beside the protocols.
      const options = { protocols, ...(origin && { headers: { origin } }) };
      super(href, options as unknown as string[]);
    }
  };
}
