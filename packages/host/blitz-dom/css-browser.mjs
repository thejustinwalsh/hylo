// Prints Chrome's RGBA for each document read as a JSON array from stdin.
import { createRequire } from "node:module";
import { size } from "./css-cases.mjs";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const documents = JSON.parse(await new Response(process.stdin).text());
const browser = await chromium.launch(
  process.env.HYLO_CHROME ? { executablePath: process.env.HYLO_CHROME } : { channel: "chrome" },
);
const page = await browser.newPage({ viewport: size, colorScheme: "dark" });
const out = [];
for (const html of documents) {
  await page.setContent(html);
  await page.evaluate(() => document.querySelector("[autofocus]")?.focus());
  await page.evaluate(() => {
    const chosen = document.querySelector("[data-select]");
    if (chosen) getSelection().selectAllChildren(chosen);
    for (const dialog of document.querySelectorAll("dialog[data-modal]")) dialog.showModal();
    document.querySelector("[data-popover]")?.showPopover();
  });
  out.push((await page.screenshot()).toString("base64"));
}
await browser.close();
process.stdout.write(JSON.stringify(out));
