// The cases that dom-support.ts compares with Chrome. This prints the results,
// so that a run in Bun and one in Hermes can be compared.
import { eventClasses } from "../../../blitz-dom/browser-state.ts";
// @ts-ignore the cases are plain JavaScript, which Node also runs
import { cases, page } from "../../../blitz-dom/dom-cases.mjs";
import { DomDocument, getComputedStyle } from "../../../blitz-dom/dom.ts";

Object.assign(globalThis, eventClasses, { getComputedStyle });
const results: string[] = [];
for (const [name, code] of cases as [string, string][]) {
  const document = new DomDocument(page, { pixelWidth: 400, pixelHeight: 300, scale: 1 });
  let result: string;
  try {
    result = JSON.stringify(new Function("document", code)(document)) ?? "undefined";
  } catch (error) {
    result = String(error);
  }
  document.close();
  results.push(result);
  console.log(name + ": " + result);
}
// What Chrome printed, from dom-browser.mjs.
const chrome = (globalThis as { chromeResults?: string[] }).chromeResults;
if (chrome) {
  const same = results.filter((result, index) => result === chrome[index]).length;
  console.log(`${same} of ${results.length} DOM cases are the same as in Chrome`);
}
console.log("dom done");
