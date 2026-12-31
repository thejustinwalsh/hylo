// Runs a page from a Vite dev server in the native window. It loads the modules
// that Vite makes for a browser, with Vite's own HMR client, so an update works
// as it does there. packages/bundler/src/dev.ts starts it.
import "../workers/dev-network.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { servePage } from "../../../packages/bundler/src/dev-page.ts";
import type { DevMessage } from "../../../packages/bundler/src/dev.ts";
import { builtins } from "../workers/builtins.ts";
import "../workers/embind.ts";
import { installWorkers } from "../workers/worker.ts";
import { serveModules, withMeta } from "./dev-modules.ts";
import { joinWindow, openPage } from "./page.ts";
import "../webgpu/wgpu-source.ts";
import { quit } from "./quit.ts";

const [address, folder, ...flags] = process.argv.slice(2);
if (!address || !folder) throw new Error("usage: dev.ts <server address> <cache folder>");
const base = new URL(address);
const send = (message: DevMessage) => process.send!(message);
// The dev server is gone.
process.on("disconnect", () => quit(0));

const server = servePage(base, folder);
serveModules(base, async (path) =>
  withMeta(await server.load(path), new URL(path, base).href),
);
const { title, html, scripts } = await server.page();

const { run } = openPage({
  title,
  html,
  baseUrl: base.href,
  dev: {
    documentUrl: pathToFileURL(join(folder, "index.html")).href,
    reload() {
      send({ type: "reload" });
    },
  },
  drawing(name) {
    const file = join(folder, "hylo-canvas", name);
    if (existsSync(file)) return readFileSync(file);
    send({ type: "bake", key: name });
    return undefined;
  },
  storage: join(folder, "local-storage.json"),
  cache: join(folder, "cache"),
  offscreen: flags.includes("--offscreen"),
});
joinWindow();
const workerModule = new URL("../workers/dev-worker.ts", import.meta.url).href;
Object.assign(globalThis.window, builtins);
installWorkers({ href: base.href, base: base.href, module: () => workerModule });
await run([
  async () => {
    try {
      for (const script of scripts)
        await import("vite:" + new URL(script, base).href.slice(base.origin.length));
      send({ type: "loaded" });
    } catch (error) {
      console.error(error);
      send({ type: "failed" });
    }
  },
]);
quit(0);
