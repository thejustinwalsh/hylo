// upper bound: flat.mjs <in.js> <sites output: names file> <out.js> <deep|absent|both>
// Appends, at the end of the page's module scope, code that puts inherited methods (deep) or an undefined value (absent)
// on every class's own prototype, for the names the profile found.
import {readFileSync,writeFileSync} from 'node:fs';
const [inp,names,out,mode,marker]=process.argv.slice(2);
let code=readFileSync(inp,'utf8');
const N=JSON.parse(readFileSync(names,'utf8'));
const classes=[...code.matchAll(/^\t*class (\w+)/gm)].map(m=>m[1]).concat([...code.matchAll(/^(?:var|let|const) (\w+) = class/gm)].map(m=>m[1]));
const uniq=[...new Set(classes)];
const add=`
;(function(){ const deep=${JSON.stringify(mode==='absent'?[]:N.deep)}, absent=${JSON.stringify(mode==='deep'?[]:N.absent)}; let n=0;
 const O=Object, P=O.prototype;
 for (const get of [${uniq.map(c=>`()=>${c}`).join(',')}]) { let C; try { C=get(); } catch(e) { continue; }
  if (typeof C!=='function'||!C.prototype) continue; const p=C.prototype; const own=O.getOwnPropertyNames(p).length; if (own>60) continue; let k=own;
  for (const name of deep) { if (k>=62) break; if (O.prototype.hasOwnProperty.call(p,name)) continue; let q=O.getPrototypeOf(p),d; while(q&&q!==P&&!(d=O.getOwnPropertyDescriptor(q,name))) q=O.getPrototypeOf(q); if(d&&'value' in d){ O.defineProperty(p,name,{value:d.value,writable:true,configurable:true,enumerable:false}); n++;k++; } }
  for (const name of absent) { if (k>=62) break; if (!(name in p)) { O.defineProperty(p,name,{value:undefined,writable:true,configurable:true,enumerable:false}); n++;k++; } }
 } })();
`;
const at=code.indexOf(marker); if(at<0) throw 'marker';
code=code.slice(0,at)+add+code.slice(at); writeFileSync(out,code);
