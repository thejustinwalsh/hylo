// Prints how Chrome breaks the lines of balanced text, and its pictures.
import { openChrome } from "../packages/host/blitz-dom/chrome.mjs";
const page = (css, body) =>
  `<!doctype html><html><head><style>html,body{margin:0;height:100%}body{padding:16px;box-sizing:border-box;color:#fff;` +
  `background:repeating-linear-gradient(90deg,#123 0 12px,#456 12px 24px)}${css}</style></head><body>${body}</body></html>`;
const fox = "The quick brown fox jumps over the lazy dog and then it sleeps until noon, once a day";
const cases = [
  ["align", "width:160px;text-align:center;font:16px sans-serif", "Some words that need two lines"],
  ["two", "font:20px sans-serif;width:150px", "one two three four"],
  ["five", "font:16px sans-serif;width:150px;text-indent:20px", "The quick <b>brown fox</b> jumps over the lazy dog and then it sleeps until noon again"],
  ["many", "font:14px sans-serif;width:90px", fox],
  ["break", "font:16px sans-serif;width:170px", "The quick brown fox jumps over it<br>and sleeps"],
  ["float", "font:16px sans-serif;width:190px", '<i style="float:left;width:40px;height:30px;background:red"></i>The quick brown fox jumps over the lazy dog now'],
];
for (let width = 60; width <= 200; width += 20) cases.push([`fox ${width}`, `font:14px sans-serif;width:${width}px`, fox]);
const browser = await openChrome("print its lines");
const tab = await browser.newPage({ viewport: { width: 240, height: 140 }, colorScheme: "dark" });
console.log("version", browser.version());
for (const [name, css, body] of cases)
  for (const wrap of ["balance", "wrap", "pretty"]) {
    await tab.setContent(page(`.t{${css};text-wrap:${wrap}}`, `<div class="t">${body}</div>`));
    const lines = await tab.evaluate(() => {
      const found = new Map();
      const walk = document.createTreeWalker(document.querySelector(".t"), NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const { data } = walk.currentNode;
        for (const word of data.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(walk.currentNode, word.index);
          range.setEnd(walk.currentNode, word.index + word[0].length);
          const { x, y, right } = range.getBoundingClientRect();
          const line = found.get(y) ?? { y, x, right, words: [] };
          line.right = right;
          line.words.push(word[0]);
          found.set(y, line);
        }
      }
      return [...found.values()].map(({ y, x, right, words }) => `${y} ${x.toFixed(2)}-${right.toFixed(2)} ${words.join(" ")}`);
    });
    console.log(`${name} / ${wrap}\n  ${lines.join("\n  ")}`);
    if (wrap !== "pretty" && !name.startsWith("fox")) console.log(`PNG ${name}-${wrap} ${(await tab.screenshot()).toString("base64")}`);
  }
await browser.close();
