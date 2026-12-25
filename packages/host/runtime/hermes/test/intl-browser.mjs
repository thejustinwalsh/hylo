// intl-browser.mjs <script> <language>: what intl.ts prints in Chrome.
import { readFileSync } from "node:fs";
import { openChrome } from "../../../blitz-dom/chrome.mjs";

const [script, locale] = process.argv.slice(2);
const browser = await openChrome("compare Intl");
const page = await browser.newPage({ locale });
page.on("console", (message) => console.log(message.text()));
await page.goto("about:blank");
await page.evaluate(readFileSync(script, "utf8"));
await browser.close();
