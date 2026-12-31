// Cache's web interface, shared by a page and its workers. Only the page accesses files.
import { refusal } from "../workers/allowed-hosts.ts";
import { readResource } from "./response-body.ts";

type Input = Request | URL | string;
function address(input: Input, base: string): string | undefined {
  if (typeof input !== "string" && !(input instanceof URL) && !(input instanceof Request)) return;
  const request = input instanceof Request ? input : undefined;
  if (
    request &&
    (request.method !== "GET" ||
      request.credentials !== "omit" ||
      request.cache === "no-store" ||
      !request.headers.keys().next().done)
  )
    return;
  try {
    const url = new URL(request ? request.url : String(input), base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || refusal(url)) return;
    url.hash = "";
    return url.href;
  } catch {
    // Invalid addresses can contain credentials. Never repeat them in an error.
    return;
  }
}

export const validType = (type: unknown) =>
  type === null || (typeof type === "string" && /^[\x20-\x7e]{0,512}$/.test(type));

export interface Body {
  bytes: Uint8Array<ArrayBuffer>;
  type: string | null;
}
export type CacheCall = { name: string; url: string } & (
  | { method: "match" | "delete" }
  | { method: "put"; body: Body }
);
export type CacheReply = Body | boolean | undefined;
export type Exchange = (call: CacheCall) => Promise<CacheReply>;

const services = new WeakMap<object, Exchange>();
export const serviceOf = (storage: object) => services.get(storage);
export const maxResponse = 24 * 1024 ** 2;

export function cacheApi(base: string, request: Exchange, limit = maxResponse) {
  const storage = {
    async open(name: string) {
      name = String(name);
      return {
        async match(input: Input): Promise<Response | undefined> {
          const url = address(input, base);
          if (!url) return;
          try {
            const reply = await request({ method: "match", name, url });
            if (typeof reply !== "object") return;
            return new Response(reply.bytes, {
              headers: reply.type === null ? {} : { "content-type": reply.type },
            });
          } catch {
            // The system can evict any of these files at any time.
            return;
          }
        },
        async put(input: Input, response: Response): Promise<void> {
          const url = address(input, base);
          if (!url) throw new TypeError("Cache.put needs a public HTTP(S) GET");
          const { headers } = response;
          const type = headers.get("content-type");
          if (
            response.status !== 200 ||
            response.bodyUsed ||
            response.body?.locked ||
            !validType(type) ||
            headers.has("set-cookie") ||
            headers.has("vary") ||
            headers.has("content-range") ||
            /(?:^|,)\s*(?:private|no-store)\b/i.test(headers.get("cache-control") ?? "") ||
            (response.url && !address(response.url, base))
          )
            throw new TypeError("Cache.put needs a public, complete and unread response");
          const bytes = await readResource(response, limit);
          await request({ method: "put", name, url, body: { bytes, type } });
        },
        async delete(input: Input): Promise<boolean> {
          const url = address(input, base);
          return !!url && (await request({ method: "delete", name, url })) === true;
        },
      };
    },
  };
  // Validate the message again at the receiving end before it can reach the store.
  services.set(storage, async (call) => {
    if (
      typeof call.name !== "string" ||
      typeof call.url !== "string" ||
      address(call.url, base) !== call.url ||
      (call.method !== "match" && call.method !== "delete" && call.method !== "put") ||
      (call.method === "put" &&
        (!(call.body.bytes instanceof Uint8Array) ||
          call.body.bytes.byteLength > limit ||
          !validType(call.body.type)))
    )
      throw new TypeError("Invalid cache request");
    return request(call);
  });
  return storage;
}
