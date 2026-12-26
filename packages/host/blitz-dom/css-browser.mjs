// Prints Chrome's RGBA for each document read as a JSON array from stdin. The argument is the
// number of pixels for each CSS pixel.
import { openChrome } from "./chrome.mjs";
import { size } from "./css-cases.mjs";
const documents = JSON.parse(await new Response(process.stdin).text());
// Playwright's `deviceScaleFactor` only makes the picture larger: Chrome still rounds the place of
// text to CSS pixels. On a screen that has more pixels, it rounds to those of the screen.
const scale = `--force-device-scale-factor=${process.argv[2] ?? 1}`;
const browser = await openChrome("compare Blitz with it", [scale]);
const page = await browser.newPage({ viewport: null, colorScheme: "dark" });
const session = await page.context().newCDPSession(page);
await session.send("Emulation.setDeviceMetricsOverride", {
  ...size,
  deviceScaleFactor: 0,
  mobile: false,
});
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
