import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { findWorkers } from "../src/workers.ts";

let folder = "";
afterEach(() => rmSync(folder, { recursive: true, force: true }));
function dist(files: Record<string, string>): string {
  folder = mkdtempSync(join(tmpdir(), "hylo-workers-"));
  for (const [name, code] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), code);
  }
  return folder;
}

test("finds the scripts that a page and its workers start", () => {
  expect(
    findWorkers(
      dist({
        "assets/index.js": `new Worker(new URL(new URL("assets/a.js", location.href).href, import.meta.url), { type: "module" });
new globalThis.Worker("/public.js?v=2");`,
        "assets/a.js": `new Worker(new URL("b.js", location.href))`,
        "assets/b.js": "",
        "public.js": "",
        "unused.js": "",
      }),
    ),
  ).toEqual({ files: ["assets/a.js", "assets/b.js", "public.js"], dynamic: [] });
});

test("names the scripts whose worker only exists at run time", () => {
  expect(
    findWorkers(
      dist({
        "blob.js": `new Worker(URL.createObjectURL(new Blob([code])))`,
        "missing.js": `new Worker("gone.js")`,
        "imports.js": `importScripts(name)`,
        "asks.js": `typeof importScripts === "function" && typeof Worker; const Worker2 = 1;`,
      }),
    ),
  ).toEqual({ files: [], dynamic: ["blob.js", "imports.js", "missing.js"] });
});
