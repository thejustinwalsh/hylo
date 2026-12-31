// stage.ts <game> <out>: builds a game's page and prepares its workers for Hermes, from the
// same list as an app with Bun. Run it with Node. <out> gets the page, worker-N.ts for each
// worker and worker-table.ts, and stdout the workers' names. bundle.ts then makes one script
// of each, and shermes a static unit of that or hermesc bytecode.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildPage } from "../../../bundler/src/build.ts";
import { stageWorkers, writeAddresses } from "../../../bundler/src/worker-stage.ts";
import { webScript } from "../web-script.ts";

const [game, out] = process.argv.slice(2) as [string, string];
const page = join(out, "page");
mkdirSync(page, { recursive: true });
const { workers, scripts } = await buildPage(game, page, "none", false);
const { entries, dynamic } = workers;
const names = stageWorkers({
  workers: entries,
  page,
  stage: out,
  target: "hermes",
  interpret: false,
  bytecode: process.env.WORKERS === "bytecode",
  limited: false,
});
writeAddresses(page);
// Only what goes into the program: the page can also read a script as a file.
const own = [
  ...scripts,
  ...entries.map(({ file, type }) => (type === "classic" ? file + ".cjs" : file)),
];
for (const file of new Set(own))
  writeFileSync(join(page, file), webScript(readFileSync(join(page, file), "utf8")));
for (const file of dynamic)
  console.error(
    `warning: ${file} can start a worker from text or a run-time address. Hermes has only the ` +
      "code of the build, so such a worker gets an error event. Give it a file: " +
      'new Worker(new URL("./worker.js", import.meta.url))',
  );
console.log(names.join("\n"));
