// game-setup.ts <folder>: prints the page's HTML, its baked drawings and
// its manifest's display as a script.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { displayOf } from "../phone/manifest.ts";
import { inlinePage } from "../../../blitz-dom/inline-page.ts";

const folder = process.argv[2]!;
const baked = join(folder, "hylo-canvas");
const drawings = Object.fromEntries(
  readdirSync(baked).map((name) => [name, readFileSync(join(baked, name)).toString("base64")]),
);
const index = join(folder, "index.html");
const { html } = inlinePage(index);
const display = displayOf(index);
console.log(`globalThis.gameSetup = ${JSON.stringify({ html, drawings, display })};`);
