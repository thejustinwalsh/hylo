import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { build as viteBuild, type BuildOptions } from "vite";
import { native, PAGE_BUILD } from "../src/vite.ts";

const { build, unsupported } = vi.hoisted(() => ({ build: vi.fn(), unsupported: vi.fn() }));
vi.mock("../src/build.ts", () => ({ build, unsupported, describe: () => "built" }));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "hylo-vite-"));
  writeFileSync(join(root, "index.html"), `<script type="module" src="./main.js"></script>`);
  writeFileSync(join(root, "main.js"), "document.title = 'game';");
  build.mockReset().mockResolvedValue({});
  unsupported.mockReset();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = (plugin = native(), options: BuildOptions = {}) =>
  viteBuild({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [plugin as never],
    build: options,
  });

test("one build makes the web page and the app", async () => {
  await run();
  expect(existsSync(join(root, "dist/index.html"))).toBe(true);
  expect(build).toHaveBeenCalledOnce();
});

test("does nothing in a dev server or in the page build of the app", () => {
  const { apply } = native();
  expect(apply({}, { command: "build" })).toBe(true);
  expect(apply({}, { command: "serve" })).toBe(false);
  vi.stubEnv(PAGE_BUILD, "1");
  expect(apply({}, { command: "build" })).toBe(false);
  vi.unstubAllEnvs();
});

test("a system that cannot build apps still gets the web page", async () => {
  unsupported.mockReturnValue("Not here.");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await run();
  expect(existsSync(join(root, "dist/index.html"))).toBe(true);
  expect(build).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("Not here."));
  warn.mockRestore();
});

test("a server bundle makes no app", async () => {
  await run(native(), { ssr: join(root, "main.js") });
  expect(build).not.toHaveBeenCalled();
});

test("resolves paths from the Vite root and passes other options on", async () => {
  await run(native({ out: "app", splash: "loader.html", name: "game", shaderSeconds: 0 }));
  expect(build.mock.calls).toEqual([
    [
      {
        root: expect.stringContaining("hylo-vite-"),
        out: expect.stringMatching(/hylo-vite-[^/]+\/app$/),
        splash: expect.stringMatching(/hylo-vite-[^/]+\/loader\.html$/),
        name: "game",
        shaderSeconds: 0,
      },
    ],
  ]);
});

test("keeps splash: false", async () => {
  await run(native({ splash: false }));
  expect(build.mock.calls[0]![0].splash).toBe(false);
});

test("a page that does not build makes no app", async () => {
  writeFileSync(join(root, "main.js"), "import './missing.js';");
  await expect(run()).rejects.toThrow("missing.js");
  expect(build).not.toHaveBeenCalled();
});

test("a failed app build fails the Vite build", async () => {
  build.mockRejectedValue(new Error("no toolchain"));
  await expect(run()).rejects.toThrow("no toolchain");
});
