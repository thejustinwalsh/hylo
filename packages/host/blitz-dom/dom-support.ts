// Runs dom-cases.mjs in Chrome and in the native document, and compares the results.
import { eventClasses } from "./browser-state.ts";
// @ts-expect-error the cases are plain JavaScript, which Node also runs
import { cases, page } from "./dom-cases.mjs";
import { DomDocument, getComputedStyle } from "./dom.ts";

const chrome = Bun.spawnSync(["node", new URL("dom-browser.mjs", import.meta.url).pathname], {
  stderr: "inherit",
});
const expected = JSON.parse(chrome.stdout.toString()) as string[];
Object.assign(globalThis, eventClasses, { getComputedStyle });
let failed = 0;
for (const [index, [name, code]] of (cases as [string, string][]).entries()) {
  const document = new DomDocument(page, { pixelWidth: 400, pixelHeight: 300, scale: 1 });
  let result: string;
  try {
    result = JSON.stringify(new Function("document", code)(document)) ?? "undefined";
  } catch (error) {
    result = String(error);
  }
  document.close();
  if (result === expected[index]) continue;
  failed++;
  console.error(`${name}\n  Chrome: ${expected[index]}\n  native: ${result}`);
}
console.log(`${cases.length - failed} of ${cases.length} DOM cases are the same as in Chrome`);
process.exit(failed ? 1 : 0);
