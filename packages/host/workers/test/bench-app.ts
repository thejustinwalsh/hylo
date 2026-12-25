// The app of bench.ts, for Bun: <transfer | stress | property>.
import { installWorkers } from "../worker.ts";
import { properties } from "./property.ts";
import { stress } from "./stress.ts";
import { transfers } from "./transfer.ts";

const href = "file:///app/index.html";
Object.assign(globalThis, { location: new URL(href) });
installWorkers({ href, base: href, module: (path) => new URL(`./${path.split("/").at(-1)}`, import.meta.url).href });
const memory = () => process.memoryUsage.rss();
if (process.argv.includes("stress")) await stress(() => new Worker("stress-scope.ts"), memory);
else if (process.argv.includes("property")) await properties(new Worker("transfer-scope.ts"));
else await transfers(new Worker("transfer-scope.ts"), memory);
process.exit(0);
