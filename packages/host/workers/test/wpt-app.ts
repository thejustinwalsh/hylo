// The page of wpt.ts without a window: it runs one test file as wpt.ts prepared it.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { installWorkers } from "../worker.ts";

const [script, address, root] = process.argv.slice(-3) as [string, string, string];
const href = pathToFileURL(address).href;
const base = pathToFileURL(root + "/index.html").href;
const module = new URL("./wpt-worker.ts", import.meta.url).href;
installWorkers({ href, base, module: () => module });
Object.assign(globalThis, { location: new URL(href) });
process.on("uncaughtException", (error) =>
  dispatchEvent(new ErrorEvent("error", { message: String(error), error })),
);
(0, eval)(readFileSync(script, "utf8"));
setTimeout(() => process.exit(2), 12_000);
