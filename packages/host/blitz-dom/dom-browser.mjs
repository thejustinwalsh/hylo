// Prints Chrome's results for dom-cases.mjs as a JSON array.
import { openChrome } from "./chrome.mjs";
import { cases, page as html } from "./dom-cases.mjs";
// Windows Server has animations off.
const browser = await openChrome("compare Blitz with it", ["--enable-smooth-scrolling"]);
const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
// A page with an address can have cookies.
await page.route("http://page.test/", (route) =>
  route.fulfill({ contentType: "text/html;charset=utf-8", body: html }),
);
// Chrome gives an image's pixels only through a canvas.
await page.addInitScript(() => {
  globalThis.pixels = (source) => {
    const { width, height } = source;
    const context = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d");
    if (source instanceof ImageData) context.putImageData(source, 0, 0);
    else context.drawImage(source, 0, 0);
    return [...context.getImageData(0, 0, width, height).data];
  };
});
const out = [];
for (const [, code] of cases) {
  await page.context().clearCookies();
  await page.goto("http://page.test/");
  out.push(
    await page.evaluate(
      (code) =>
        new Function(`return (async () => { ${code} })()`)().then(
          (value) => JSON.stringify(value) ?? "undefined",
          String,
        ),
      code,
    ),
  );
}
await browser.close();
process.stdout.write(JSON.stringify(out));
