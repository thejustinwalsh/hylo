// Where Chrome puts the baseline of text, on a screen with two pixels for each CSS pixel and
// with Playwright's `deviceScaleFactor`, which imitates one. A test, not for release.
import { createRequire } from "node:module";
const require = createRequire(new URL("../packages/bundler/package.json", import.meta.url));
const { chromium } = require("playwright-core");
const sizes = [[20, 0], [40, 22], [60, 33], [100, 55], [120, 66], [136, 75], [160, 88], [200, 110]];
const html = `<body style="margin:0">${sizes
  .map(([size, line]) => `<div style="font:${size}px/${line ? line + "px" : "normal"} sans-serif;white-space:nowrap"><span>Hg</span><i style="display:inline-block;width:1px;height:0"></i></div>`)
  .join("")}`;
const { ascent: a, descent: d } = { ascent: 1854 / 2048, descent: 434 / 2048 };
const round = (n) => Math.floor(n + 0.5);
function expected(size, line, scale, linux) {
  let [up, down] = [round(a * size * scale), round(d * size * scale)];
  if (linux && down < d * size * scale) [up, down] = [up - 1, down + 1];
  return (up + Math.floor((line * scale - up - down) / 2)) / scale;
}
const modes = {
  "real, with a size of the page": [["--force-device-scale-factor=2"], { viewport: null }, true, true],
  "real at 1, with a size of the page": [["--force-device-scale-factor=1"], { viewport: null }, true, true],
};
const rows = [];
for (const [name, [args, options, headless = true, sized]] of Object.entries(modes)) {
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", args, headless });
    const page = await browser.newPage(options);
    if (sized) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 240, height: 140, deviceScaleFactor: 0, mobile: false });
    }
    await page.setContent(html);
    const picture = await page.screenshot();
    console.log("SIZE", name, picture.readUInt32BE(16), picture.readUInt32BE(20), await page.evaluate(() => [innerWidth, innerHeight, document.documentElement.clientWidth, matchMedia("(max-width:240px)").matches].join()));
    const got = await page.evaluate(() => [
      devicePixelRatio,
      ...[...document.querySelectorAll("div")].map((div) => {
        const [span, mark] = div.children;
        const { top } = div.getBoundingClientRect();
        return [mark.getBoundingClientRect().bottom - top, span.getBoundingClientRect().height, div.getBoundingClientRect().height];
      }),
    ]);
    rows.push([name, browser.version(), got]);
  } catch (error) {
    rows.push([name, "", String(error).split("\n")[0]]);
  }
  await browser?.close();
}
for (const [name, version, got] of rows) {
  console.log(`\n${name} ${version}`);
  if (typeof got === "string") { console.log("  " + got); continue; }
  console.log("  pixels for each CSS pixel: " + got[0]);
  for (const [i, [size, line]] of sizes.entries()) {
    const [base, content, box] = got[i + 1];
    const models = line
      ? ` | css ${expected(size, line, 1, false)}, css + Linux ${expected(size, line, 1, true)}, screen ${expected(size, line, 2, false)}, screen + Linux ${expected(size, line, 2, true)}`
      : "";
    console.log(`  RESULT ${size}/${line}: baseline ${base}, text ${content}, line ${box}${models}`);
  }
}
