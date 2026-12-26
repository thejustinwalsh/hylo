const main=document.getElementById("main"); const o=[];
for (const h of ['<button>a</button>','<button disabled>a</button>','<input>','<input disabled>','<textarea></textarea>','<textarea disabled></textarea>','<button style="background:#cfc">a</button>','<input style="background:#cfc">','<input readonly>'])
 { main.innerHTML=h; const s=getComputedStyle(main.firstChild); o.push([h,s.color,s.backgroundColor,s.border,s.borderTopColor,s.borderBottomColor]); }
return o;
