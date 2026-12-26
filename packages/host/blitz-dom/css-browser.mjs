// Prints Chrome's RGBA for each document read as a JSON array from stdin. The argument is the
// number of pixels for each CSS pixel.
import { openChrome } from "./chrome.mjs";
import { size } from "./css-cases.mjs";
const documents = JSON.parse(await new Response(process.stdin).text());
const browser = await openChrome("compare Blitz with it");
const page = await browser.newPage({
  viewport: size,
  colorScheme: "dark",
  deviceScaleFactor: Number(process.argv[2] ?? 1),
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
