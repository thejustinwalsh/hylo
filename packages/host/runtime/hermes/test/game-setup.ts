// game-setup.ts <folder>: prints the page's HTML and baked drawings as a script.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const folder = process.argv[2]!;
const baked = join(folder, "hylo-canvas");
const drawings = Object.fromEntries(
  readdirSync(baked).map((name) => [name, readFileSync(join(baked, name)).toString("base64")]),
);
const html = readFileSync(join(folder, "index.html"), "utf8");
console.log(`globalThis.gameSetup = ${JSON.stringify({ html, drawings })};`);
