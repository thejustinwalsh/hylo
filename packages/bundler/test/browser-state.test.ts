import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHistory, openStorage } from "../../host/blitz-dom/browser-state.ts";

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), "hylo-storage-"))));
afterEach(() => {
  vi.useRealTimers();
  rmSync(folder, { recursive: true, force: true });
});
const open = (file?: string) => {
  const { storage, save } = openStorage(file);
  return { storage: storage as Storage, save };
};

it("keeps localStorage for the next session", () => {
  const file = join(folder, "new/local-storage.json");
  const first = open(file);
  first.storage.setItem("score", 12 as never);
  first.storage.name = "Ada";
  first.storage.setItem("gone", "x");
  first.storage.removeItem("gone");
  first.save();
  const { storage } = open(file);
  expect(storage.getItem("score")).toBe("12");
  expect(storage.name).toBe("Ada");
  expect(storage.getItem("gone")).toBeNull();
  expect([storage.length, storage.key(0), Object.keys(storage)]).toEqual([
    2,
    "score",
    ["score", "name"],
  ]);
  expect(readdirSync(join(folder, "new"))).toEqual(["local-storage.json"]);
});

it("saves soon after a change, without a call", () => {
  vi.useFakeTimers();
  const file = join(folder, "a.json");
  const { storage } = open(file);
  storage.setItem("a", "1");
  storage.setItem("a", "2");
  expect(readdirSync(folder)).toEqual([]);
  vi.advanceTimersByTime(100);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ a: "2" });
  storage.clear();
  vi.advanceTimersByTime(100);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
});

it("keeps a damaged file instead of replacing it", () => {
  const file = join(folder, "a.json");
  writeFileSync(file, '{"a":');
  const { storage, save } = open(file);
  expect(storage.length).toBe(0);
  storage.setItem("b", "1");
  save();
  expect(readFileSync(file + ".damaged", "utf8")).toBe('{"a":');
});

it("stores keys that are also names of an object", () => {
  const file = join(folder, "a.json");
  const first = open(file);
  expect(first.storage.getItem("constructor")).toBeNull();
  first.storage.setItem("__proto__", "1");
  first.storage.setItem("getItem", "2");
  first.save();
  const { storage } = open(file);
  expect([storage.getItem("__proto__"), storage.getItem("getItem")]).toEqual(["1", "2"]);
});

it("moves location through the history", async () => {
  const location = { href: "file:///game/index.html", search: "", hash: "", pathname: "" };
  const popped: unknown[] = [];
  const history = createHistory(location, (state) => popped.push(state));
  history.pushState({ level: 1 }, "", "?level=1");
  history.pushState({ level: 2 }, "", "#two");
  expect([location.search, location.hash, history.length]).toEqual(["?level=1", "#two", 3]);
  history.back();
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect([location.hash, popped, history.state]).toEqual(["", [{ level: 1 }], { level: 1 }]);
  history.replaceState(null, "");
  history.go(-9);
  expect([history.length, history.state]).toEqual([3, null]);
});
