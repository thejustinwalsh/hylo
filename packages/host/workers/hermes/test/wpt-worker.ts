import { start } from "../../scope.ts";
import { installWorkers } from "../../worker.ts";

installWorkers({ href: start.href, base: start.base, module: () => "wpt-worker" });
await import("../../run-text.ts");
