// localStorage of blitz-dom/browser-state.ts between two runs, in a folder that
// does not exist yet. The same file runs in Bun and in Hermes.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { openCacheStorage } from "../../../blitz-dom/cache-storage.ts";
import { dataFolder, openStorage } from "../../../blitz-dom/browser-state.ts";

const id = "dev.hylo.hermes.test";
const folder = (globalThis as { testFolder?: string }).testFolder ?? dataFolder(id);
const file = folder + "/local-storage.json";
type Items = Storage & Record<string, string | undefined>;
const open = () => openStorage(file) as { storage: Items; save(): void };

const before = open();
const run = Number(before.storage.getItem("run") ?? 0) + 1;
console.log(`run ${run}, saved before: ${JSON.stringify(before.storage.getItem("best"))}`);
before.storage.setItem("run", String(run));
before.storage.best = 'é "42" 🎮';
before.storage.setItem("gone", "x");
before.storage.removeItem("gone");
console.log("before the timer: " + existsSync(file + ".new"));
await new Promise((resolve) => setTimeout(resolve, 200));
const text = readFileSync(file, "utf8");
console.log("in the file: " + text);
const after = open();
console.log("opened again: " + after.storage.length + " " + after.storage.best);
writeFileSync(file, '{"half');
const warn = console.warn;
console.warn = () => {};
console.log("a damaged file: " + open().storage.length + " " + existsSync(file + ".damaged"));
console.warn = warn;
writeFileSync(file, text);
try {
  writeFileSync(folder + "/no/such/folder", "");
} catch {
  console.log("a write into no folder fails");
}
const cache = await openCacheStorage(folder, "https://example.test/app/").open("art");
const key = new URL("https://example.test/app/item");
const hit = await cache.match(key);
if (run === 1) {
  if (hit) throw new Error("Unexpected cached data");
  const blob = new Blob([new Uint8Array([0, 255, 42])], { type: "application/octet-stream" });
  await cache.put("item#icon", new Response(blob));
} else {
  if (!hit) throw new Error("Missing cached data");
  console.log("cache hit: " + hit.headers.get("content-type") + " " + new Uint8Array(await hit.arrayBuffer()).join(","));
  console.log("cache delete: " + await cache.delete(key));
}
console.log("state done");
