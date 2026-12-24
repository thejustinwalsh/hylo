// Prints Chrome's RGBA for each document read as a JSON array from stdin.
import { createRequire } from "node:module";
import { size } from "./css-cases.mjs";
const { chromium } = createRequire(new URL("../dom-composition/package.json", import.meta.url))("playwright-core");
const documents = JSON.parse(await new Response(process.stdin).text());
const browser = await chromium.launch({
  executablePath: process.env.HYLO_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
const page = await browser.newPage({ viewport: size, colorScheme: "dark" });
const out = [];
for (const html of documents) {
  await page.setContent(html);
  await page.evaluate(() => document.querySelector("[autofocus]")?.focus());
  out.push((await page.screenshot()).toString("base64"));
}
await browser.close();
process.stdout.write(JSON.stringify(out));
