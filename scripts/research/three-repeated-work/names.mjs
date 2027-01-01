import {readFileSync,writeFileSync} from 'node:fs';
const [c,st,out,min]=process.argv.slice(2);
const L=readFileSync(c,'utf8').split('\n'); const d={},a={};
for(const l of readFileSync(st,'utf8').trim().split('\n')){const v=l.split(' ').map(Number); const s=L[v[0]-1]; if(!/get_by_id_rjs_inline/.test(s)) continue; const p=/\/\*(.*?)\*\//.exec(s)[1]; if(!/^\w+$/.test(p)) continue; const k=v.slice(4); d[p]=(d[p]??0)+k[6]; a[p]=(a[p]??0)+k[10];}
const pick=o=>Object.entries(o).filter(([,n])=>n>=+min).sort((x,y)=>y[1]-x[1]).map(([k])=>k);
const r={deep:pick(d),absent:pick(a)}; console.log(r.deep.length,r.absent.length,r.absent.join(' ')); writeFileSync(out,JSON.stringify(r));
