const main = document.getElementById("main"); const out=[];
for (const f of ["13.333px Arial","13.333px system-ui","16px Arial","20px Arial","40px Arial","100px Arial","20px monospace","100px monospace","100px Menlo","100px Courier","100px 'Courier New'","100px Georgia","100px Verdana","bold 100px Verdana","100px Times","100px Helvetica","100px 'Helvetica Neue'","100px system-ui"]) {
 const row=[f];
 for (const s of [1,2,3,10]) { main.innerHTML = `<input size="${s}" style="border:0;padding:0;font:${f}">`; row.push(Math.round(main.firstChild.getBoundingClientRect().width*100)/100); }
 main.innerHTML=`<span style="font:${f}">x</span><span style="font:${f}">0</span>`; row.push(...[...main.children].map(e=>Math.round(e.getBoundingClientRect().width*100)/100));
 out.push(row);
}
return out;
