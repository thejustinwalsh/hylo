// Prints a picture of Chrome's plain form controls.
import { openChrome } from "../packages/host/blitz-dom/chrome.mjs";
const browser = await openChrome("print its controls");
const tab = await browser.newPage({ viewport: { width: 330, height: 200 }, deviceScaleFactor: 2 });
const row = `<button>Go</button> <button class="b">Go</button> <button class="f">Go</button> <button class="c">Go</button> <button disabled>Go</button> <input type="button" value="Go"><br><input value="one" size="6"> <input class="b" value="one" size="6"> <input class="f" value="one" size="6"> <input value="one" size="6" disabled><br><textarea rows="2" cols="9">two</textarea> <textarea class="b" rows="2" cols="9">two</textarea> <input type="search" value="a" size="5">`;
await tab.setContent(`<!doctype html><meta charset="utf-8"><style>body{margin:8px;background:#9ab;font:16px sans-serif;line-height:30px}.b{background:#cfc}.f{font-size:20px}.c{color:#00f;border-color:red}</style><body>${row}</body>`);
console.log("STYLES", JSON.stringify(await tab.evaluate(() => [...document.querySelectorAll("button,input,textarea")].map((e) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return [e.tagName, e.className, s.fontFamily, s.fontSize, s.color, s.backgroundColor, s.borderTopColor, s.borderTopStyle, s.borderBottomColor, s.borderRadius, s.appearance, r.x, r.y, r.width, r.height]; }))));
const png = (await tab.screenshot({ type: "png" })).toString("base64");
for (let i = 0; i < png.length; i += 4000) console.log("PNG " + png.slice(i, i + 4000));
await browser.close();
