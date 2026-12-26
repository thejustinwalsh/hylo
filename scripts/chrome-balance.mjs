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
