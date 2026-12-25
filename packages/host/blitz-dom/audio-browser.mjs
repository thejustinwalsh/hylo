// Prints Chrome's results for audio-cases.mjs as a JSON array.
import { cases, setup } from "./audio-cases.mjs";
import { openChrome } from "./chrome.mjs";

const browser = await openChrome("compare audio");
const page = await browser.newPage();
const out = [];
for (const [, code] of cases) {
  await page.setContent("<!doctype html><button>x</button>");
  await page.click("button");
  out.push(
    await page.evaluate(
      (code) =>
        new Function(`return (async () => { ${code} })()`)().then(
          (value) => JSON.stringify(value) ?? "undefined",
          String,
        ),
      setup + code,
    ),
  );
}
await browser.close();
process.stdout.write(JSON.stringify(out));
