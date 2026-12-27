import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, test, vi } from "vitest";
import { restrictAppFiles } from "../../host/workers/app-files.ts";
import { read } from "../../host/workers/read-text.ts";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "hylo-files-")));
const resources = join(folder, "resources");
const asset = join(resources, "skin color.txt");
const other = join(folder, "skin color.txt");
mkdirSync(resources);
writeFileSync(asset, "asset");
writeFileSync(other, "fixture");
const system = vi.fn(async () => new Response("fetched"));
vi.stubGlobal("fetch", system);
restrictAppFiles(resources);
afterAll(() => {
  vi.unstubAllGlobals();
  rmSync(folder, { recursive: true, force: true });
});

describe("packaged desktop file policy", () => {
  test("serves packaged files and preserves requests and web URLs", async () => {
    const url = pathToFileURL(asset);
    const request = new Request(url);
    expect(await (await fetch(request)).text()).toBe("fetched");
    expect(system).toHaveBeenLastCalledWith(request, undefined);
    const web = "https://example.invalid/skin";
    await fetch(web, { method: "HEAD" });
    expect(system).toHaveBeenLastCalledWith(web, { method: "HEAD" });
    expect(read(url.href)).toBe("asset");
  });

  test("denies other paths before fetch or the worker text loader opens them", async () => {
    const address = pathToFileURL(other);
    await expect(fetch(address.href)).rejects.toThrow("outside the app's resources");
    await expect(fetch(new Request(address))).rejects.toThrow("outside the app's resources");
    expect(() => read(address.href)).toThrow("outside the app's resources");
  });

  test("checks canonical file locations as well as their names", async () => {
    const directoryLink = join(resources, "linked");
    symlinkSync(folder, directoryLink, process.platform === "win32" ? "junction" : "dir");
    const address = pathToFileURL(join(directoryLink, "skin color.txt"));
    await expect(fetch(address)).rejects.toThrow("outside the app's resources");
    expect(() => read(address.href)).toThrow("outside the app's resources");
  });
});
