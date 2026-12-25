// The page of the same tests as ../../test/bench.ts, on Hermes. BENCH is transfer, stress or
// property.
import { native } from "../../../runtime/hermes/native.ts";
import { properties } from "../../test/property.ts";
import { stress } from "../../test/stress.ts";
import { transfers } from "../../test/transfer.ts";
import { installWorkers } from "../../worker.ts";

const href = "file:///app/index.html";
Object.assign(globalThis, { location: new URL(href) });
installWorkers({ href, base: href, module: (path) => path.split("/").at(-1) });
const { hyloWorkers } = globalThis as unknown as { hyloWorkers: { resident(): number } };
const memory = () => hyloWorkers.resident();
if (native.env("BENCH") === "stress") await stress(() => new Worker("stress-worker"), memory);
else if (native.env("BENCH") === "property") await properties(new Worker("transfer-worker"));
else await transfers(new Worker("transfer-worker"), memory);
