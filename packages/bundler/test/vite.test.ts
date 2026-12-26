import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { build as viteBuild, createServer, type BuildOptions, type ServerOptions } from "vite";
import { native, PAGE_BUILD } from "../src/vite.ts";

// The first real Vite build takes about 3 seconds, and longer on a busy computer.
vi.setConfig({ testTimeout: 30_000 });

const { build, unsupported, openDevApp } = vi.hoisted(() => ({
  build: vi.fn(),
  unsupported: vi.fn(),
  openDevApp: vi.fn(),
}));
vi.mock("../src/dev.ts", () => ({ openDevApp }));
vi.mock("../src/build.ts", async (original) => ({
  fromRoot: (await original<typeof import("../src/build.ts")>()).fromRoot,
  build,
  unsupported,
  describe: () => "built",
}));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "hylo-vite-"));
  writeFileSync(join(root, "index.html"), `<script type="module" src="./main.js"></script>`);
  writeFileSync(join(root, "main.js"), "document.title = 'game';");
  build.mockReset().mockResolvedValue({});
  unsupported.mockReset();
  openDevApp.mockReset();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = (plugin = native(), options: BuildOptions = {}, mode = "production") =>
  viteBuild({
    mode,
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [plugin as never],
    build: options,
  });

test("development mode builds the debug variant for the plugin's target", async () => {
  unsupported.mockReturnValue("this system has no desktop build");
  await run(native({ target: "android" }), {}, "development");
  expect(build).toHaveBeenLastCalledWith({ root, target: "android", debug: true });
  await run(native({ target: "android" }));
  expect(build).toHaveBeenLastCalledWith({ root, target: "android" });
});

test("one build makes the web page and the app", async () => {
  await run();
  expect(existsSync(join(root, "dist/index.html"))).toBe(true);
  expect(build).toHaveBeenCalledOnce();
});

test("does nothing in the page build of the app or when dev is off", () => {
  vi.stubEnv("VITEST", "");
  expect(native().apply({}, { command: "build" })).toBe(true);
  expect(native().apply({}, { command: "serve" })).toBe(true);
  expect(native({ dev: false }).apply({}, { command: "serve" })).toBe(false);
  expect(native({ dev: false }).apply({}, { command: "build" })).toBe(true);
  vi.stubEnv("VITEST", "true");
  expect(native().apply({}, { command: "serve" })).toBe(false);
  vi.stubEnv(PAGE_BUILD, "1");
  expect(native().apply({}, { command: "build" })).toBe(false);
  vi.unstubAllEnvs();
});

async function serve(plugins = [native()], options: ServerOptions = {}) {
  vi.stubEnv("VITEST", "");
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    base: "/game/",
    plugins: plugins as never[],
    server: { host: "127.0.0.1", port: 0, ...options },
  });
  vi.unstubAllEnvs();
  if (!options.middlewareMode) await server.listen();
  await new Promise((next) => setTimeout(next, 200));
  return server;
}

test("the dev server opens one app, tells it about changes and closes it", async () => {
  const app = { changed: vi.fn(), close: vi.fn() };
  openDevApp.mockReturnValue(app);
  const server = await serve([native({ network: ["cdn.test"] }), native()]);
  expect(openDevApp).toHaveBeenCalledOnce();
  const [address, cache, network] = openDevApp.mock.calls[0]!;
  expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/game\/$/);
  expect(cache).toMatch(/\.vite\/hylo$/);
  expect(network).toEqual(["cdn.test"]);
  // The system can also report the files that the test has just written.
  app.changed.mockClear();
  server.watcher.emit("change", join(root, "main.js"));
  expect(app.changed).toHaveBeenCalledOnce();
  await server.close();
  expect(app.close).toHaveBeenCalledOnce();
});

test("the dev server warns about what the app cannot do", async () => {
  openDevApp.mockReturnValue({ changed() {}, close() {} });
  writeFileSync(join(root, "main.js"), "navigator.share({});");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const server = await serve();
  await server.transformRequest("/main.js");
  await vi.waitFor(() =>
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/navigator\.share.*\(main\.js:1:1\)/)),
  );
  await server.close();
  warn.mockRestore();
});

test("a dev server opens no app without its own address or on another system", async () => {
  await (await serve([native()], { middlewareMode: true })).close();
  unsupported.mockReturnValue("Not here.");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await (await serve()).close();
  expect(openDevApp).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("Not here."));
  warn.mockRestore();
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
