// The entry of every worker beside a dev server. A script of the server loads
// as a module, with Vite's changes. Any other text runs as in an app.
import "./dev-network.ts";
import { serveModules, withMeta } from "../blitz-dom/dev-modules.ts";
import { hold, start } from "./scope.ts";
import { installWorkers } from "./worker.ts";

const base = new URL(start.base);
installWorkers({ href: start.href, base: start.base, module: () => import.meta.url });
if (start.href.startsWith(base.origin + "/")) {
  const network = fetch;
  serveModules(base, async (path) => {
    const url = new URL(path, base).href;
    const response = await network(url);
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return withMeta(await response.text(), url);
  });
  // Vite wraps a classic worker's imports in importScripts, which cannot wait for the server.
  const script = start.href.slice(base.origin.length).replace(/\btype=classic\b/, "type=module");
  await hold(() => import("vite:" + script));
} else await hold(() => import("./run-text.ts"));
