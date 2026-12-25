// The entry of every worker beside `hylo dev`. It gets its modules from the dev server over a
// connection of its own.
import { hold, start } from "../../../workers/scope.ts";
import { installWorkers } from "../../../workers/worker.ts";
import { native } from "../native.ts";
import { connect, forwardConsole, shareTexts, useNetwork } from "./dev-channel.ts";
import { load, serveModules } from "./dev-modules.ts";
import { workerOf } from "./dev-worker-name.ts";

installWorkers({ href: start.href, base: start.base, module: workerOf(start.base) });
connect(Number(native.env("HYLO_DEV")));
forwardConsole();
shareTexts();
useNetwork(start.base);
serveModules(start.base);
// Vite wraps a classic worker's imports in importScripts, which cannot wait for the server.
const { origin } = new URL(start.base);
const script = start.href.slice(origin.length).replace(/\btype=classic\b/, "type=module");
await hold(() =>
  start.href.startsWith(origin + "/") ? load(script) : import("../../../workers/run-text.ts"),
);
