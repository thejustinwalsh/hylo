// Cache Storage for public binary responses. The page owns the disk store. As in FileCache,
// slots are reusable because the phone filesystem can truncate a file but cannot unlink it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheApi, maxResponse, validType } from "./cache-api.ts";

const limits = { entries: 128, bytes: 48 * 1024 ** 2, resource: maxResponse };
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

  return cacheApi(
    base,
    async (call) => {
      // Neither the URL (including its query), the cache name nor request headers go on disk.
      const key = await sha256(JSON.stringify([origin, call.name, call.url]));
      if (call.method === "delete") return transaction(() => change(key));
      if (call.method === "put") {
        const { bytes, type } = call.body;
        const digest = await sha256(bytes);
        await transaction(() => change(key, { bytes, type, digest }));
        return;
      }
      return transaction(async () => {
        const entry = (await read()).find((item) => item.key === key);
        if (!entry) return;
        const bytes = readFileSync(path(entry.slot)) as Uint8Array<ArrayBuffer>;
        if (entry.size !== bytes.length || entry.digest !== (await sha256(bytes))) return;
        return { bytes, type: entry.type };
      });
    },
    Math.min(limit.resource, limit.bytes),
  );
}
