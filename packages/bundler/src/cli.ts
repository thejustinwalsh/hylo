#!/usr/bin/env node
import { parseArgs } from "node:util";
import { build, describe } from "./build.ts";

const usage = `Usage: hylo build [folder] [--out folder] [--name name] [--optimize none|game|all] [--explain trim|allocations]

Builds a Vite game into a native macOS app folder. The game's files don't change.
--optimize runs the Hylo optimizer on the game's code, or also on three.js.
--explain prints which parts of the runtime are kept, or where objects are allocated.`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      name: { type: "string" },
      play: { type: "string" },
      optimize: { type: "string" },
      explain: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, root = ".", ...extra] = positionals;
  if (values.help) console.log(usage);
  else if (command !== "build" || extra.length) throw new Error(usage);
  else {
    const { help: _, optimize = "none", explain, ...options } = values;
    if (optimize !== "none" && optimize !== "game" && optimize !== "all") throw new Error(usage);
    if (explain !== undefined && explain !== "trim" && explain !== "allocations")
      throw new Error(usage);
    console.log(describe(await build({ root, optimize, ...(explain && { explain }), ...options })));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
