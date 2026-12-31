// Cache Storage for public binary responses. The page owns the disk store. As in FileCache,
// slots are reusable because the phone filesystem can truncate a file but cannot unlink it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refusal } from "../workers/allowed-hosts.ts";
import { readResource } from "./file-cache.ts";

const limits = { entries: 128, bytes: 48 * 1024 ** 2, resource: 24 * 1024 ** 2 };
interface Entry {
  key: string;
  slot: number;
  size: number;
  type: string | null;
  digest: string;
}

async function sha256(data: Uint8Array<ArrayBuffer> | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const sum = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(sum), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type Input = Request | URL | string;
function address(input: Input, base: string): string | undefined {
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

const validType = (type: unknown) =>
  type === null || (typeof type === "string" && /^[\x20-\x7e]{0,512}$/.test(type));
const sum = (text: unknown) => typeof text === "string" && /^[a-f0-9]{64}$/.test(text);
const empty = new Uint8Array();

// The page can have many independent handles to the same cache. Serialize disk transactions,
// including index checksums, but never wait for a response stream inside a transaction.
let next = Promise.resolve();
function transaction<T>(run: () => Promise<T>): Promise<T> {
  const result = next.then(run);
  next = result.then(
    () => {},
    () => {},
  );
  return result;
}

export function openCacheStorage(folder: string, base: string, limit = limits) {
  const origin = new URL(base).origin;
  const directory = join(folder, "responses-v1");
  const index = join(directory, "index");
  const path = (slot: number) => join(directory, String(slot));
  let sweep = true;

  async function read(): Promise<Entry[]> {
    if (existsSync(index)) {
      const text = readFileSync(index, "utf8");
      const data = text.slice(64);
      if (text.slice(0, 64) === (await sha256(data))) {
        try {
          const entries: Entry[] = JSON.parse(data);
          const slots = new Set<number>();
          let total = 0;
          if (
            Array.isArray(entries) &&
            entries.length <= limit.entries &&
            entries.every(({ key, slot, size, type, digest }) => {
              if (!Number.isInteger(slot) || slot < 0 || slot > limit.entries || slots.has(slot))
                return false;
              slots.add(slot);
              return (
                Number.isInteger(size) &&
                size >= 0 &&
                size <= limit.resource &&
                (total += size) <= limit.bytes &&
                validType(type) &&
                sum(key) &&
                sum(digest)
              );
            })
          )
            return entries;
        } catch {
          // Start over on the next write, including any orphaned slots.
        }
      }
    }
    sweep = true;
    return [];
  }

  async function change(
    key: string,
    put?: { bytes: Uint8Array<ArrayBuffer>; type: string | null; digest: string },
  ) {
    const before = await read();
    const entries = before.filter((entry) => entry.key !== key);
    if (!put && entries.length === before.length) return false;
    mkdirSync(directory, { recursive: true });
    const taken = new Set(before.map((entry) => entry.slot));
    if (sweep) {
      // The last process might have ended on either side of an index rename.
      for (let slot = 0; slot <= limit.entries; slot++) {
        if (!taken.has(slot) && existsSync(path(slot))) writeFileSync(path(slot), empty);
      }
      sweep = false;
    }
    let slot = 0;
    if (put) {
      const { bytes, type, digest } = put;
      let total = entries.reduce((bytes, item) => bytes + item.size, bytes.length);
      while (total > limit.bytes || entries.length >= limit.entries) total -= entries.shift()!.size;
      // One extra slot keeps even a replacement intact until the index rename commits.
      while (taken.has(slot)) slot++;
      entries.push({ key, slot, size: bytes.length, type, digest });
    }
    const data = JSON.stringify(entries);
    const text = (await sha256(data)) + data;
    try {
      if (put) writeFileSync(path(slot), put.bytes);
      writeFileSync(index + ".new", text);
      renameSync(index + ".new", index);
    } catch (error) {
      sweep = true;
      if (put && existsSync(path(slot))) writeFileSync(path(slot), empty);
      throw error;
    }
    for (const entry of entries) taken.delete(entry.slot);
    for (const old of taken) {
      try {
        writeFileSync(path(old), empty);
      } catch {
        sweep = true;
      }
    }
    return true;
  }

  return {
    async open(name: string) {
      // Neither the URL (including its query), the cache name nor request headers go on disk.
      const cache = String(name);
      const keyOf = (url: string) => sha256(JSON.stringify([origin, cache, url]));
      return {
        async match(input: Input): Promise<Response | undefined> {
          const url = address(input, base);
          if (!url) return;
          try {
            const key = await keyOf(url);
            return await transaction(async () => {
              const entry = (await read()).find((item) => item.key === key);
              if (!entry) return;
              const bytes = readFileSync(path(entry.slot)) as Uint8Array<ArrayBuffer>;
              if (entry.size !== bytes.length || entry.digest !== (await sha256(bytes))) return;
              return new Response(bytes, {
                headers: entry.type === null ? {} : { "content-type": entry.type },
              });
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
          const bytes = await readResource(response, Math.min(limit.resource, limit.bytes));
          const key = await keyOf(url);
          const digest = await sha256(bytes);
          await transaction(() => change(key, { bytes, type, digest }));
        },
        async delete(input: Input): Promise<boolean> {
          const url = address(input, base);
          if (!url) return false;
          const key = await keyOf(url);
          return transaction(() => change(key));
        },
      };
    },
  };
}
