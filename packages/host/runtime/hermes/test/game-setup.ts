// game-setup.ts <folder>: prints the page's HTML and baked drawings as a script.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inlinePage } from "../../../blitz-dom/inline-page.ts";

const folder = process.argv[2]!;
const baked = join(folder, "hylo-canvas");
const drawings = Object.fromEntries(
  readdirSync(baked).map((name) => [name, readFileSync(join(baked, name)).toString("base64")]),
);
const { html } = inlinePage(join(folder, "index.html"));
console.log(`globalThis.gameSetup = ${JSON.stringify({ html, drawings })};`);
