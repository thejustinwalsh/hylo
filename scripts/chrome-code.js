const main = document.getElementById("main"); main.style.cssText="font:20px/30px monospace;width:300px";
const out=[]; const b=main.getBoundingClientRect(); const f=(r)=>[r.left-b.left,r.top-b.top,r.width,r.height].map(Math.round).join(",");
for (const h of ['one <span style="padding:4px 10px;margin:0 5px">two</span> three','<span style="padding:0 10px">two</span>','one <span style="padding:0 10px">two <b style="padding:0 6px">x</b></span> y']) {
 main.innerHTML=h; const s=main.querySelector("span"), t=s.firstChild; const r=document.createRange();
 const row=[]; r.selectNodeContents(t); row.push([...r.getClientRects()].map(f)); r.setStart(t,1); r.setEnd(t,3); row.push([...r.getClientRects()].map(f)); r.setStart(t,0); r.setEnd(t,0); row.push(f(r.getBoundingClientRect())); r.setStart(t,3); r.setEnd(t,3); row.push(f(r.getBoundingClientRect())); r.selectNodeContents(main); row.push([...r.getClientRects()].map(f)); out.push(row);
}
return out;
