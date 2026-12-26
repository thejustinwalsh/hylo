// Prints what Chrome does with a script.
import { readFileSync } from "node:fs";
import { openChrome } from "../packages/host/blitz-dom/chrome.mjs";
import { page } from "../packages/host/blitz-dom/dom-cases.mjs";
const browser = await openChrome("print its answer");
const tab = await browser.newPage({ viewport: { width: 400, height: 300 } });
await tab.setContent(page);
const code = readFileSync(new URL("./chrome-code.js", import.meta.url), "utf8");
for (const line of await tab.evaluate((body) => new Function(`return (async () => { ${body} })()`)(), code)) console.log("RESULT", JSON.stringify(line));
await browser.close();
// And its pictures of pages.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
const pages = new URL("./chrome-pages.json", import.meta.url);
if (existsSync(pages)) {
  const { names, documents } = JSON.parse(readFileSync(pages, "utf8"));
  for (const scale of ["1", "2"]) {
    const script = new URL("../packages/host/blitz-dom/css-browser.mjs", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
    const run = spawnSync(process.execPath, [script, scale], { input: JSON.stringify(documents), encoding: "utf8", maxBuffer: 1 << 28 });
    if (run.status) console.log(run.stderr);
    else JSON.parse(run.stdout).forEach((png, i) => console.log("PICTURE", scale, names[i], png));
  }
}
