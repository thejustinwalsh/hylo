// game-setup.ts <folder>: prints the page's HTML, its baked drawings, its manifest's
// display, and the splash page as a script. HYLO_RECORDINGS is the game's hylo-shaders
// folder, whose pipelines the app then makes behind the splash page.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { displayOf } from "../phone/manifest.ts";
import { safeAreaWarning } from "../phone/safe-area.ts";
import { readRecordings } from "../../../../bundler/src/recordings.ts";
import { readSplash } from "../../../../bundler/src/splash.ts";
import { inlinePage } from "../../../blitz-dom/inline-page.ts";

const folder = process.argv[2]!;
const baked = join(folder, "hylo-canvas");
const drawings = Object.fromEntries(
  readdirSync(baked).map((name) => [name, readFileSync(join(baked, name)).toString("base64")]),
);
const index = join(folder, "index.html");
const { html, scripts } = inlinePage(index);
const warning = safeAreaWarning(
  html,
  scripts.map((file) => readFileSync(file, "utf8")),
);
if (warning) console.error("Warning: " + warning);
// The build's option.
const safeArea = process.env.HYLO_SAFE_AREA === "1";
const display = displayOf(index);
const recordings = process.env.HYLO_RECORDINGS;
const start = recordings && {
  precache: readRecordings(recordings).recording,
  splash: readSplash(dirname(recordings)),
};
console.log(
  `globalThis.gameSetup = ${JSON.stringify({ html, drawings, display, safeArea, ...start })};`,
);
