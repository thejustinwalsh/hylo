const main = document.getElementById("main"); main.style.cssText = "";
const T = [
 `<p style='width:120px;font:20px/30px monospace;margin:7px'>one <b>two three <i>four five</i></b> six <u>seven</u></p>`,
 `<p style='width:120px;font:20px/30px Arial;margin:7px'>one <b>two three <i>four five</i></b> six <u>seven</u></p>`,
 `<p style='width:120px;font:20px/30px monospace;margin:7px'>one <b>two three four five</b> six</p>`,
 `<p style='width:120px;font:20px/30px monospace;margin:7px'><b>one two three four five</b> six</p>`,
 `<p style='width:120px;font:20px/30px monospace;margin:7px'>one <b>two <i>three four five</i></b> six</p>`,
 `<p style='width:90px;font:20px/30px monospace;margin:7px'>one <b>two three four</b> six</p>`,
 `<p style='width:120px;font:20px/30px monospace;margin:7px'>one <b>two threeandmore four five</b> six</p>`,
 `<p style='width:120px;font:20px/30px monospace;margin:7px'>one <b>two threeandmore</b> six</p>`,
 `<p style='width:120px;font:20px/30px monospace;margin:7px'>one <b>two </b>threeandmore six</p>`,
 `<p style='width:120px;font:20px/30px monospace;margin:7px'>one <b>two</b> threeandmore six</p>`,
];
const out = [];
for (const html of T) { main.innerHTML = html; const f = (r) => [r.left, r.top, r.width].map((x) => Math.round(x)).join(","); out.push([...main.querySelectorAll("b,i")].map((e) => e.nodeName.toLowerCase() + ":" + [...e.getClientRects()].map(f).join(" "))); }
return out;
