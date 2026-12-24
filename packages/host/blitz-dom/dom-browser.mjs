// Prints Chrome's results for dom-cases.mjs as a JSON array.
import { createRequire } from "node:module";
import { cases, page as html } from "./dom-cases.mjs";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const browser = await chromium.launch(
  process.env.HYLO_CHROME ? { executablePath: process.env.HYLO_CHROME } : { channel: "chrome" },
);
const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
const out = [];
for (const [, code] of cases) {
  await page.setContent(html);
  out.push(
    await page.evaluate((code) => {
      try {
        return JSON.stringify(new Function(code)()) ?? "undefined";
      } catch (error) {
        return String(error);
      }
    }, code),
  );
}
await browser.close();
process.stdout.write(JSON.stringify(out));
