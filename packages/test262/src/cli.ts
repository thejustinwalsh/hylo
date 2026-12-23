import { readFileSync } from "node:fs";
import { summarizeTest262Inventory, summarizeTest262Reports } from "./index.ts";

function main(args: string[]) {
  if (args.length === 1 && args[0] === "--inventory") {
    return summarizeTest262Inventory(readFileSync(0, "utf8").split(/\r?\n/));
  }
  if (!args.length || args.some((arg) => arg.startsWith("-"))) {
    throw new Error("Supply JSON report paths or use --inventory with a file list on stdin");
  }
  return summarizeTest262Reports(args.map((path) => JSON.parse(readFileSync(path, "utf8"))));
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
