#!/usr/bin/env node
import { parseArgs } from "node:util";
import { build, describe } from "./build.ts";

const usage = `Usage: hylo build [folder] [--out folder] [--name name] [--explain]

Builds a Vite game into a native macOS app folder. The game's files don't change.
--explain prints which parts of the runtime are kept or removed, and why.`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      name: { type: "string" },
      play: { type: "string" },
      explain: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, root = ".", ...extra] = positionals;
  if (values.help) console.log(usage);
  else if (command !== "build" || extra.length) throw new Error(usage);
  else {
    const { help: _, ...options } = values;
    console.log(describe(await build({ root, ...options })));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
