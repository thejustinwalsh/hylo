import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileCache, lifetime } from "../../host/blitz-dom/file-cache.ts";
import { allowHosts } from "../../host/workers/allowed-hosts.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "hylo-cache-"));
  vi.useFakeTimers({ now: Date.parse("2026-01-01T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
  allowHosts(undefined);
  rmSync(folder, { recursive: true, force: true });
});
const later = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
type Answer =
  | { status?: number; body?: string; headers?: Record<string, string> }
  | "offline"
  | "broken";

/** Loads `url` once, and tells what the server was asked. */
async function load(cache: FileCache, answer: Answer | Answer[], url = "https://cdn.test/a.png") {
  const asked: Record<string, string>[] = [];
  const answers = [answer].flat();
  const file = cache.load(
    url,
    async (headers) => {
      asked.push(headers);
      const answer = answers[asked.length - 1] ?? answers.at(-1)!;
      if (answer === "broken")
        return new Response(
          new ReadableStream({ pull: () => Promise.reject(new TypeError("broken")) }),
        );
      if (answer === "offline") throw new TypeError("no connection");
      const { status = 200, body = "", headers: given = {} } = answer;
      return new Response(status === 304 ? null : body, { status, headers: given });
    },
    (_, bytes) => {
      if (bytes[0] === 60) throw new Error("a page");
    },
  );
  const done = file.then(
    (bytes) => new TextDecoder().decode(bytes),
    (error: Error) => error,
  );
  // The time until the second try.
  if (answers.some((each) => typeof each === "string")) await vi.advanceTimersByTimeAsync(1000);
  const text = await done;
  return { text, asked };
}
const hour = { "cache-control": "max-age=3600", etag: '"1"' };

it("asks once while a file is fresh, also in the next session", async () => {
  const first = new FileCache(folder);
  expect(await load(first, { body: "one", headers: hour })).toEqual({ text: "one", asked: [{}] });
  first.save();
  const second = new FileCache(folder);
  later(3599);
  expect(await load(second, "offline")).toEqual({ text: "one", asked: [] });
});

it("asks whether an old file changed", async () => {
  const cache = new FileCache(folder);
  await load(cache, { body: "one", headers: hour });
  later(3601);
  const same = await load(cache, { status: 304, headers: hour });
  expect(same).toEqual({ text: "one", asked: [{ "if-none-match": '"1"' }] });
  expect((await load(cache, "offline")).asked).toEqual([]);
  later(3601);
  expect((await load(cache, { body: "two", headers: hour })).text).toBe("two");
  expect(await load(cache, "offline")).toEqual({ text: "two", asked: [] });
});

it("shows an old file without a connection, or when the server or the network answers wrongly", async () => {
  const cache = new FileCache(folder);
  await load(cache, { body: "one", headers: { "cache-control": "no-cache" } });
  for (const answer of ["offline", { status: 503 }, { body: "<html>Sign in" }] as Answer[]) {
    const { text, asked } = await load(cache, answer);
    expect([text, asked.length]).toEqual(["one", 1]);
  }
});

it("forgets a file that is gone or that nobody may keep", async () => {
  const cache = new FileCache(folder);
  await load(cache, { body: "one", headers: { "cache-control": "no-cache" } });
  expect(String((await load(cache, { status: 404 })).text)).toContain("404");
  expect((await load(cache, "offline")).text).toBeInstanceOf(TypeError);
  await load(cache, { body: "secret", headers: { "cache-control": "no-store, max-age=9" } });
  expect((await load(cache, "offline")).text).toBeInstanceOf(TypeError);
  cache.save();
  for (const name of readdirSync(folder))
    if (name !== "index.json") expect(statSync(join(folder, name)).size).toBe(0);
});

it("asks once more when a connection fails, but not when the server answers", async () => {
  const cache = new FileCache(folder);
  const one: Answer = { body: "one", headers: hour };
  const at = (name: string) => `https://cdn.test/${name}.png`;
  expect(await load(cache, ["offline", one], at("a"))).toEqual({ text: "one", asked: [{}, {}] });
  expect(await load(cache, ["broken", one], at("b"))).toEqual({ text: "one", asked: [{}, {}] });
  const never = await load(cache, "offline", at("c"));
  expect([never.text, never.asked.length]).toEqual([new TypeError("no connection"), 2]);
  for (const status of [404, 503])
    expect((await load(cache, { status }, at("d"))).asked).toEqual([{}]);
  let requests = 0;
  const gone = cache.load(
    at("f"),
    async () => {
      requests++;
      const body = new ReadableStream({ pull: () => Promise.reject(new TypeError("broken")) });
      return new Response(body, { status: 404 });
    },
    () => {},
  );
  await Promise.all([expect(gone).rejects.toThrow("404"), vi.advanceTimersByTimeAsync(1000)]);
  expect(requests).toBe(1);
  allowHosts(["other.test"]);
  expect((await load(cache, "offline", at("e"))).asked).toEqual([{}]);
});

function streamed(chunks: number[][], headers?: Record<string, string>) {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks.shift();
        if (chunk) controller.enqueue(Uint8Array.from(chunk));
        else controller.close();
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  const response = new Response(body, headers && { headers });
  return { response, body, cancel };
}

it("returns a resource at the download limit even when it is too large to store on disk", async () => {
  const cache = new FileCache(folder, 4, 5);
  const { response, body, cancel } = streamed([[1], [2, 3], [4, 5]], hour);
  const file = await cache.load(
    "https://cdn.test/a.png",
    async () => response,
    () => {},
  );
  expect(file).toEqual(Uint8Array.of(1, 2, 3, 4, 5));
  expect(body.locked).toBe(false);
  expect(cancel).not.toHaveBeenCalled();
  cache.save();
  expect(readdirSync(folder)).toEqual([]);
});

it.each([undefined, { "content-length": "4", "content-encoding": "gzip" }])(
  "stops an oversized response without another request, with headers %j",
  async (headers) => {
    const cache = new FileCache(folder, 100, 5);
    const { response, body, cancel } = streamed([[1, 2, 3], [4, 5, 6], [7]], headers);
    const get = vi.fn(async () => response);
    const check = vi.fn();
    const file = cache.load("https://cdn.test/a.png", get, check);
    await Promise.all([
      expect(file).rejects.toThrow("5-byte download limit"),
      vi.runAllTimersAsync(),
    ]);
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(get).toHaveBeenCalledOnce();
    expect(check).not.toHaveBeenCalled();
    cache.save();
    expect(readdirSync(folder)).toEqual([]);
  },
);

it("keeps a stale file when the replacement exceeds the download limit", async () => {
  const cache = new FileCache(folder, 100, 5);
  const url = "https://cdn.test/a.png";
  await load(cache, { body: "one", headers: { "cache-control": "no-cache", etag: '"1"' } });
  const { response, cancel } = streamed(
    [
      [1, 2, 3],
      [4, 5, 6],
    ],
    hour,
  );
  const get = vi.fn(async () => response);
  const bytes = await cache.load(url, get, () => {});
  expect(new TextDecoder().decode(bytes)).toBe("one");
  expect(get.mock.calls).toEqual([[{ "if-none-match": '"1"' }]]);
  expect(cancel).toHaveBeenCalledOnce();
  expect((await load(cache, "offline")).text).toBe("one");
});

it("a host that is no longer allowed gives nothing from the disk", async () => {
  const cache = new FileCache(folder);
  await load(cache, { body: "one", headers: hour });
  allowHosts(["other.test"]);
  expect((await load(cache, "offline")).text).toBeInstanceOf(TypeError);
});

it("the least recently used file goes first, and its slot is used again", async () => {
  const cache = new FileCache(folder, 40);
  const url = (name: string) => `https://cdn.test/${name}`;
  for (const name of "abcd") await load(cache, { body: name.repeat(10), headers: hour }, url(name));
  await load(cache, "offline", url("a"));
  await load(cache, { body: "eeeeeeeeee", headers: hour }, url("e"));
  const kept: string[] = [];
  for (const name of "abcde")
    if (typeof (await load(cache, "offline", url(name))).text === "string") kept.push(name);
  expect(kept.join("")).toBe("acde");
  cache.save();
  expect(readdirSync(folder).sort()).toEqual(["0", "1", "2", "3", "index.json"]);
  // Too large beside the others.
  await load(cache, { body: "f".repeat(11), headers: hour }, url("f"));
  expect((await load(cache, "offline", url("f"))).text).toBeInstanceOf(TypeError);
});

it("damaged files are downloaded again", async () => {
  const cache = new FileCache(folder);
  await load(cache, { body: "one", headers: hour });
  cache.save();
  // Another address took the slot, and the index was not written after that.
  writeFileSync(join(folder, "0"), "https://cdn.test/b.png\nxyz");
  expect((await load(new FileCache(folder), { body: "new", headers: hour })).text).toBe("new");
  writeFileSync(join(folder, "index.json"), "{");
  expect((await load(new FileCache(folder), { body: "new", headers: hour })).asked).toEqual([{}]);
});

it("without a folder it keeps nothing", async () => {
  const cache = new FileCache();
  await load(cache, { body: "one", headers: hour });
  expect((await load(cache, "offline")).text).toBeInstanceOf(TypeError);
});

it("reads the headers", () => {
  const now = Date.now();
  const life = (headers: Record<string, string>) => lifetime(new Headers(headers), now);
  const date = (days: number) => new Date(now + days * 86_400_000).toUTCString();
  expect(life({ "cache-control": "public, max-age=60", age: "10" })).toBe(50_000);
  expect(life({ "cache-control": "s-maxage=60" })).toBe(0);
  expect(life({ "cache-control": "max-age=60, no-cache" })).toBe(0);
  expect(life({ "cache-control": "NO-STORE" })).toBeNull();
  expect(life({ vary: "*" })).toBeNull();
  expect(life({ expires: date(1), date: date(0) })).toBe(86_400_000);
  expect(life({ expires: "0" })).toBe(0);
  expect(life({ "last-modified": date(-10), date: date(0) })).toBe(86_400_000);
  expect(life({})).toBe(0);
});
