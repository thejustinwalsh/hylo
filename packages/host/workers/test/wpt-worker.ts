// The entry of each worker of wpt-app.ts. It is an app's worker-text entry.
import { start } from "../scope.ts";
import { installWorkers } from "../worker.ts";

installWorkers({ href: start.href, base: start.base, module: () => import.meta.url });
await import("../run-text.ts");
