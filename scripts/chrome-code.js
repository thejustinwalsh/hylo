const main = document.getElementById("main"); main.style.cssText = "font:16px/24px Arial;width:200px";
const pad = 'style="padding:3px 8px;border:2px solid;margin:0 5px"';
const T = [
 `one <span ${pad}>two</span> three`, `<span ${pad}>first</span> <b>second</b>`, `x <span ${pad}>a <b ${pad}>nested</b></span> y`, `x <span ${pad}><b ${pad}>nested</b> z</span> y`,
 `some <span ${pad}>words that wrap over more than one line here</span> end`, `<span ${pad}><img width="20" height="30"></span> after`, `a<span ${pad}></span>b`,
 `<span style="padding-left:10px">left</span><span style="padding-right:10px">right</span>|`, `<span style="margin-left:-5px">neg</span> <span style="margin-right:-5px">neg</span>x`,
 `<div style="text-align:center"><span ${pad}>mid</span></div>`, `<div style="text-align:right">a <span ${pad}>right</span></div>`, `<div style="display:inline-block"><span ${pad}>shrink</span></div>|`,
 `<div style="display:flex"><div><span ${pad}>in flex</span></div><i>x</i></div>`, `<a href="#" ${pad}>link</a> and <kbd ${pad}>K</kbd>`, `<span ${pad}>To</span><span ${pad}>AV</span>`,
 `<span style="font-size:30px;padding:2px 4px">Big<small>small</small></span> x`, `<div dir="rtl">one <span style="padding-left:3px;padding-right:12px">two</span> three</div>`,
 `<span ${pad}>a<br>b</span>`, `<span style="padding:0 4px;letter-spacing:2px">spaced</span>|`, `<span style="padding:0 20px">averyveryverylongwordthatbreaks</span>`,
 `long words before the end of a <span ${pad}>badge</span>`, `<label ${pad}><input size="2"> in</label> <span>x</span>`,
];
const out = [];
for (const html of T) { main.innerHTML = html; const b = main.getBoundingClientRect(); const f = (r) => [r.left - b.left, r.top - b.top, r.width, r.height].map((x) => Math.round(x)).join(","); out.push([Math.round(b.height), ...[...main.querySelectorAll("*")].filter((e) => e.nodeName !== "BR").map((e) => e.nodeName.toLowerCase() + ":" + [...e.getClientRects()].map(f).join(" ")), "off:" + [...main.querySelectorAll("span")].map((e) => e.offsetWidth + "x" + e.offsetHeight + "@" + e.offsetLeft).join(" ")]); }
return out;
