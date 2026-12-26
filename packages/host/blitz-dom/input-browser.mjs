// Prints Chrome's results for input-cases.mjs as a JSON array.
import { openChrome } from "./chrome.mjs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cases, code, files, page as html, setup } from "./input-cases.mjs";

const browser = await openChrome("compare the input with Chrome");
const page = await browser.newPage({ viewport: { width: 400, height: 500 } });
const folder = mkdtempSync(join(tmpdir(), "hylo-input-"));
const path = (name) => join(folder, name);
for (const [name, content] of Object.entries(files)) writeFileSync(path(name), content);
const devtools = await page.context().newCDPSession(page);
const middle = async (id) => {
  const { x, y, width, height } = await page.locator("#" + id).boundingBox();
  return [x + width / 2, y + height / 2];
};
const out = [];
for (const [, steps] of cases) {
  await page.goto("about:blank");
  await page.setContent(html);
  await page.evaluate(setup);
  const results = [];
  /** The answer to a file dialog, which the next frame has. */
  let answered;
  const frame = async () => {
    await answered;
    await page.evaluate(
      "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))",
    );
  };
  let last;
  let count = 0;
  for (const step of steps) {
    if (step.hold) {
      await page.keyboard.down(step.key);
      await frame();
      await page.keyboard.up(step.key);
    } else if (step.key) await page.keyboard.press(step.key);
    else if (step.frame) await frame();
    else if (step.waitForBlur)
      await page.waitForFunction((id) => document.activeElement?.id !== id, step.waitForBlur);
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
    } else if (step.choose)
      answered = page
        .waitForEvent("filechooser")
        .then((chooser) => chooser.setFiles(step.choose.map(path)));
    else if (step.compose !== undefined)
      await devtools.send("Input.imeSetComposition", {
        text: step.compose,
        selectionStart: step.compose.length,
        selectionEnd: step.compose.length,
      });
    else if (step.commit) await devtools.send("Input.insertText", { text: step.commit });
    else if (step.carry) {
      const [from, ...over] = step.carry;
      await page.mouse.move(...(await middle(from)));
      await page.mouse.down();
      for (const id of over) await page.mouse.move(...(await middle(id)), { steps: 1 });
      await page.mouse.up();
    } else if (step.dropFiles) {
      const [x, y] = await middle(step.dropFiles);
      const data = { items: [], files: step.files.map(path), dragOperationsMask: 1 };
      for (const type of ["dragEnter", "dragOver", "drop"])
        await devtools.send("Input.dispatchDragEvent", { type, x, y, data });
    } else results.push((await page.evaluate(`(() => {${code(step.run)}})()`)) ?? null);
  }
  out.push([...(await page.evaluate("eventLog")), ...results.map((value) => JSON.stringify(value))]);
}
await browser.close();
rmSync(folder, { recursive: true });
process.stdout.write(JSON.stringify(out));
