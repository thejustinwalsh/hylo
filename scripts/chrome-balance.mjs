// Prints the sizes and colors of Chrome's plain form controls.
import { openChrome } from "../packages/host/blitz-dom/chrome.mjs";
const browser = await openChrome("print its controls");
const tab = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
const html = (scheme, body) => `<!doctype html><meta charset="utf-8"><style>:root{color-scheme:${scheme}}body{margin:8px;font:16px sans-serif}</style><body>${body}</body>`;
await tab.setContent(html("light", ""));
console.log("SIZES", JSON.stringify(await tab.evaluate(() => {
  const out = [];
  for (const font of ["", "20px Arial", "16px monospace", "16px sans-serif", "16px serif", "24px 'Courier New'", "bold 18px Verdana", "16px system-ui", "40px Georgia"]) {
    const row = [font];
    for (const tag of ['<input size="1">', '<input size="6">', "<input>", '<input size="40">', '<input type="password">', '<input type="search">', '<input type="number">', '<input type="email" size="6">', '<textarea cols="1"></textarea>', '<textarea cols="9"></textarea>', "<textarea></textarea>", '<textarea style="overflow:hidden"></textarea>', '<textarea rows="4" style="line-height:30px"></textarea>']) {
      document.body.innerHTML = tag; const e = document.body.firstChild; e.style.font = font; if (/line-height/.test(tag)) e.style.lineHeight = "30px";
      const s = getComputedStyle(e), r = e.getBoundingClientRect(); const x = parseFloat(s.paddingLeft) + parseFloat(s.paddingRight) + parseFloat(s.borderLeftWidth) * 2; row.push([+(r.width - x).toFixed(3), +r.height.toFixed(3)]);
    }
    out.push(row);
  }
  const more = ['<div style="width:50px"><input></div>', '<div style="display:flex;width:400px"><input></div>', '<div style="display:flex;width:60px"><input></div>', '<div style="display:inline-block"><input></div>', '<input style="display:block">', '<input style="width:auto;max-width:50px">', '<div style="display:grid;width:300px"><input></div>', '<input style="width:50%">', '<div style="display:flex;flex-direction:column;width:300px"><input></div>', '<div style="float:left"><input style="width:100%"></div>'];
  for (const m of more) { document.body.innerHTML = m; const r = document.querySelector("input").getBoundingClientRect(); out.push([m, r.width]); }
  return out;
})));
const controls = '<button>Go</button><button class="d" disabled>Go</button><input value="one"><input value="one" disabled><textarea>one</textarea>';
for (const scheme of ["light", "dark"]) {
  await tab.setContent(html(scheme, controls));
  console.log("COLORS " + scheme, JSON.stringify(await tab.evaluate(() => [...document.body.children].map((e) => { const s = getComputedStyle(e); return [e.tagName, s.color, s.backgroundColor, s.borderTopColor]; }))));
  for (const which of ["button", "input", "textarea"]) {
    const box = await tab.evaluate((w) => { const r = document.querySelector(w).getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }, which);
    for (const state of ["plain", "hover", "active"]) {
      if (state === "plain") await tab.mouse.move(1000, 800); else await tab.mouse.move(box[0] + 6, box[1] + 6);
      if (state === "active") await tab.mouse.down();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const png = (await tab.screenshot({ clip: { x: Math.floor(box[0]) - 2, y: Math.floor(box[1]) - 2, width: 16, height: Math.ceil(box[3]) + 4 } })).toString("base64");
      if (state === "active") await tab.mouse.up();
      console.log(`PNG ${scheme}-${which}-${state} ${png}`);
    }
  }
}
await browser.close();
