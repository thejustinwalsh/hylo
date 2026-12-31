import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cacheFolder } from "../../host/blitz-dom/browser-state.ts";
import { serviceOf } from "../../host/blitz-dom/cache-api.ts";
import { serveCache, workerCache } from "../../host/workers/cache.ts";
import { openCacheStorage } from "../../host/blitz-dom/cache-storage.ts";
import { allowHosts } from "../../host/workers/allowed-hosts.ts";
import { scriptGaps } from "../src/gaps.ts";

const base = "https://example.test/app/";
const urls = ["a", "b", "c", "d"];
let folder: string;
let disk: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "hylo-responses-"));
  disk = join(folder, "responses-v1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  allowHosts(undefined);
  rmSync(folder, { recursive: true, force: true });
});
const files = () => readdirSync(disk).filter((file) => /^\d+$/.test(file));
const size = () => files().reduce((total, file) => total + statSync(join(disk, file)).size, 0);
const open = () => openCacheStorage(folder, base).open("files");

it("persists binary data and its content type under the app origin and cache name", async () => {
  allowHosts(["example.test"]);
  const cache = await open();
  const bytes = new Uint8Array([0, 255, 32, 128]);
  const type = "application/octet-stream";
  const response = new Response(bytes, {
    headers: { "content-type": type, "x-ignored": "hidden" },
  });
  await cache.put("a?b#one", response);
  expect(response.bodyUsed).toBe(true);
  const after = await open();
  const request = new Request(base + "a?b#two", { credentials: "omit" });
  const hit = await after.match(request);
  expect(hit?.status).toBe(200);
  expect([...hit!.headers]).toEqual([["content-type", type]]);
  expect(new Uint8Array(await hit!.arrayBuffer())).toEqual(bytes);
  expect(await after.match("a")).toBeUndefined();
  expect(await (await openCacheStorage(folder, base).open("other")).match(request)).toBeUndefined();
  const other = await openCacheStorage(folder, "https://other.test/").open("files");
  expect(await other.match(request)).toBeUndefined();
  expect(await after.delete(new URL("a?b", base))).toBe(true);
  expect(await cache.delete("a?b")).toBe(false);
  expect(await cache.match(request)).toBeUndefined();
  expect(size()).toBe(0);
});

it("never uses a URL or a cache name as a path, or writes their values to the index", async () => {
  const cache = await openCacheStorage(folder, base).open("../../secret");
  await cache.put("/../secret?token=secret", new Response("ok"));
  expect(readdirSync(folder)).toEqual(["responses-v1"]);
  expect(readFileSync(join(disk, "index"), "utf8")).not.toMatch(/secret|example|token/);
  expect(files()).toEqual(["0"]);
  expect(await (await cache.match("/secret?token=secret"))?.text()).toBe("ok");
  allowHosts(["other.test"]);
  expect(await cache.match("/secret?token=secret")).toBeUndefined();
});

it("does not store unsafe keys, request variants, cookies or partial and private responses", async () => {
  allowHosts(["example.test"]);
  const cache = await open();
  for (const request of [
    "file:///private/file",
    "data:,test",
    "https://other.test",
    "https://user:secret@example.test",
    new Request(base, { credentials: "omit", method: "POST" }),
    new Request(base, { credentials: "include" }),
    new Request(base, { credentials: "omit", cache: "no-store" }),
    new Request(base, { credentials: "omit", headers: { authorization: "secret" } }),
  ]) {
    await expect(cache.put(request, new Response("no"))).rejects.toThrow("public HTTP(S) GET");
    expect(await cache.match(request)).toBeUndefined();
    expect(await cache.delete(request)).toBe(false);
  }
  const used = new Response("used");
  await used.text();
  for (const response of [
    used,
    new Response("partial", { status: 206 }),
    new Response(null, { status: 204 }),
    new Response("a", { headers: { "cache-control": "max-age=10, No-Store" } }),
    new Response("a", { headers: { "cache-control": "private" } }),
    new Response("a", { headers: { "set-cookie": "id=secret" } }),
    new Response("a", { headers: { vary: "Authorization" } }),
  ])
    await expect(cache.put(base, response)).rejects.toThrow("public, complete");
  expect(readdirSync(folder)).toEqual([]);
});

it("bounds slots and bytes across caches, reclaims evictions and rejects oversized streams", async () => {
  const caches = openCacheStorage(folder, base, { entries: 2, bytes: 6, resource: 5 });
  const a = await caches.open("a");
  const b = await caches.open("b");
  await a.put("one", new Response("12345"));
  await b.put("two", new Response("12"));
  expect(await a.match("one")).toBeUndefined();
  await a.put("three", new Response("3"));
  await a.put("four", new Response("4"));
  expect(await b.match("two")).toBeUndefined();
  expect(size()).toBe(2);
  await a.put("three", new Response("54321"));
  expect(size()).toBe(6);
  expect(files()).toHaveLength(3);
  let canceled = false;
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(3));
    },
    cancel() {
      canceled = true;
    },
  });
  await expect(a.put("three", new Response(stream))).rejects.toThrow("5-byte download limit");
  expect(canceled).toBe(true);
  const text = new ReadableStream({
    start(controller) {
      controller.enqueue("bad");
      controller.close();
    },
  });
  await expect(a.put("three", new Response(text))).rejects.toThrow("byte chunks");
  expect(await (await a.match("three"))?.text()).toBe("54321");
});

it("keeps concurrent writes from distinct handles and never mixes a body and its headers", async () => {
  const handles = await Promise.all(urls.map(open));
  await Promise.all(handles.map((cache, i) => cache.put(urls[i]!, new Response(String(i)))));
  for (const [i, url] of urls.entries())
    expect(await (await handles[0]!.match(url))?.text()).toBe(String(i));
  await Promise.all(
    handles.map((cache, i) =>
      cache.put("shared", new Response(String(i), { headers: { "content-type": "text/x-" + i } })),
    ),
  );
  const hit = await (await open()).match("shared");
  expect(hit?.headers.get("content-type")).toBe("text/x-" + (await hit?.text()));
  expect(size()).toBe(5);
});

it("leaves the committed entry intact on a failed replacement and discards stranded files", async () => {
  const cache = await open();
  await cache.put("a", new Response("old"));
  const temporary = join(disk, "index.new");
  mkdirSync(temporary);
  await expect(cache.put("a", new Response("lost"))).rejects.toThrow();
  expect(await (await cache.match("a"))?.text()).toBe("old");
  expect(size()).toBe(3);
  rmSync(temporary, { recursive: true });
  writeFileSync(join(disk, "99"), "uncommitted");
  const after = await open();
  await after.put("a", new Response("new"));
  expect(size()).toBe(3);
  expect(await (await after.match("a"))?.text()).toBe("new");
});

it("treats damage as a miss and refuses even a checksummed index naming an invalid slot", async () => {
  const cache = await open();
  await cache.put("a", new Response("abc"));
  writeFileSync(join(disk, "0"), "bad");
  expect(await cache.match("a")).toBeUndefined();
  const index = join(disk, "index");
  const original = readFileSync(index, "utf8");
  writeFileSync(index, original.slice(1));
  expect(await cache.match("a")).toBeUndefined();
  const unsafe = original.slice(64).replace('"slot":0', '"slot":"../outside"');
  writeFileSync(index, createHash("sha256").update(unsafe).digest("hex") + unsafe);
  writeFileSync(join(folder, "outside"), "abc");
  expect(await cache.match("a")).toBeUndefined();
  await cache.put("a", new Response("restored"));
  expect(await (await cache.match("a"))?.text()).toBe("restored");
  expect(readFileSync(join(folder, "outside"), "utf8")).toBe("abc");
});

it("warns about missing Cache Storage methods but accepts the named-cache API", () => {
  expect(
    scriptGaps(
      'caches.open("files").then(cache => cache.match("a")); caches.keys();',
      "app.ts",
    ).map((gap) => gap.feature),
  ).toEqual(["caches.keys"]);
});

it("serializes page, worker and nested worker writes and keeps reply ports private", async () => {
  const page = openCacheStorage(folder, base, { entries: 3, bytes: 9, resource: 5 });
  const worker = workerCache(base + "workers/first.js", "first");
  const child = workerCache(base + "workers/second.js", "second");
  const calls: string[] = [];
  vi.stubGlobal("postMessage", (message: object, transfer: Transferable[]) => {
    const [marker, packet] = Object.entries(structuredClone(message, { transfer }))[0]!;
    calls.push(marker);
    void serveCache(serviceOf(marker === "first" ? page : worker)!, packet);
  });
  const [a, b, c] = await Promise.all([page.open("art"), worker.open("art"), child.open("art")]);
  await Promise.all([
    a.put("workers/a", new Response("abc")),
    b.put("b", new Response("def")),
    c.put(
      "c",
      new Response(new Uint8Array([0, 255, 3]), { headers: { "content-type": "image/png" } }),
    ),
  ]);
  expect(size()).toBe(9);
  const hit = await a.match("workers/c");
  expect(hit?.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await hit!.arrayBuffer())).toEqual(new Uint8Array([0, 255, 3]));
  expect(await (await c.match("a"))?.text()).toBe("abc");
  expect(await (await c.match("b"))?.text()).toBe("def");
  expect(await b.delete("a")).toBe(true);
  expect(await a.match("workers/a")).toBeUndefined();
  await expect(c.put("big", new Response("123456"))).rejects.toThrow("unavailable");
  expect(size()).toBe(6);
  expect(calls).toContain("second");
  expect(calls).toContain("first");
});

it("applies page policy even to malformed requests from a worker", async () => {
  const storage = openCacheStorage(folder, base);
  const exchange = serviceOf(storage)!;
  allowHosts(["example.test"]);
  for (const url of ["https://other.test/a", "https://user:password@example.test/", "../local"]) {
    await expect(exchange({ name: "art", method: "match", url })).rejects.toThrow("Invalid cache");
  }
  await expect(
    exchange({
      name: "art",
      url: base,
      method: "put",
      body: { bytes: new Uint8Array(3), type: "image/png\r\nX-Header: test" },
    }),
  ).rejects.toThrow("Invalid cache");
  expect(readdirSync(folder)).toEqual([]);
});

it("uses the app's platform cache folder across desktop, Steam and Android", () => {
  const id = "dev.example.app";
  const env = { XDG_CACHE_HOME: join(folder, "xdg"), LOCALAPPDATA: join(folder, "local") };
  for (const platform of ["linux", "android", "win32", "darwin"]) {
    vi.stubGlobal("process", { platform, env });
    const actual = cacheFolder(id);
    vi.unstubAllGlobals();
    expect(actual).toBe(
      platform === "darwin"
        ? join(homedir(), "Library/Caches", id)
        : platform === "win32"
          ? join(env.LOCALAPPDATA, id, "Cache")
          : join(env.XDG_CACHE_HOME, id),
    );
  }
});
