// Prints Chrome's results for input-cases.mjs as a JSON array.
import { openChrome } from "./chrome.mjs";
import { cases, code, page as html, setup } from "./input-cases.mjs";

const browser = await openChrome("compare the input with Chrome");
const page = await browser.newPage({ viewport: { width: 400, height: 500 } });
const out = [];
for (const [, steps] of cases) {
  await page.goto("about:blank");
  await page.setContent(html);
  await page.evaluate(setup);
  const results = [];
  let last;
  let count = 0;
  for (const step of steps) {
    if (step.key) await page.keyboard.press(step.key);
    else if (step.frame)
      await page.evaluate(
        "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))",
      );
    else if (step.click) {
      const { x, y } = await page.locator("#" + step.click).boundingBox();
      await page.mouse.move(x + 6, y + 8);
      count = last === step.click ? count + 1 : 1;
      last = step.click;
      const button = step.button === 2 ? "right" : "left";
      await page.mouse.down({ button, clickCount: count });
      await page.mouse.up({ button, clickCount: count });
    } else if (step.drag) {
      const { x, y } = await page.locator("#" + step.drag).boundingBox();
      const [from, ...to] = step.at;
      await page.mouse.move(x + from, y + 8);
      await page.mouse.down();
      for (const at of to) await page.mouse.move(x + at, y + 8);
      await page.mouse.up();
    } else results.push((await page.evaluate(`(() => {${code(step.run)}})()`)) ?? null);
  }
  out.push([...(await page.evaluate("eventLog")), ...results.map((value) => JSON.stringify(value))]);
}
await browser.close();
process.stdout.write(JSON.stringify(out));
