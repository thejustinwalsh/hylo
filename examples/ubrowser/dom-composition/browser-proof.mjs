import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";

const site = await preview({
  root: fileURLToPath(new URL(".", import.meta.url)),
  preview: { host: "127.0.0.1", port: 0 },
  logLevel: "silent",
});
const executablePath =
  process.env.HYLO_CHROME ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : undefined);
let browser;
try {
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({
    viewport: { width: 320, height: 200 },
    deviceScaleFactor: 2,
  });
  const address = site.httpServer.address();
  await page.goto(`http://127.0.0.1:${address.port}/`);
  const first = await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const button = document.querySelector("button");
    const rect = (node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x, y, width, height];
    };
    button.focus();
    return {
      canvas: rect(canvas),
      button: rect(button),
      focus: document.activeElement.tagName,
      hits: [
        [20, 20],
        [32, 32],
      ].map(([x, y]) => document.elementFromPoint(x, y).tagName),
    };
  });
  assert.deepEqual(first, {
    canvas: [16, 16, 196, 128],
    button: [28, 28, 80, 32],
    focus: "BUTTON",
    hits: ["CANVAS", "BUTTON"],
  });
  await page.getByRole("button", { name: "Resume" }).click();
  await page.setViewportSize({ width: 416, height: 200 });
  const second = await page.evaluate(() => {
    const { x, y, width, height } = document.querySelector("canvas").getBoundingClientRect();
    return {
      canvas: [x, y, width, height],
      hit: document.elementFromPoint(32, 32).tagName,
      score: document.getElementById("score").textContent,
      dpr: devicePixelRatio,
    };
  });
  assert.deepEqual(second, {
    canvas: [16, 16, 292, 128],
    hit: "CANVAS",
    score: "Score: 7",
    dpr: 2,
  });
  console.log(JSON.stringify({ chromium: browser.version(), first, second }, null, 2));
} finally {
  await browser?.close();
  await site.close();
}
