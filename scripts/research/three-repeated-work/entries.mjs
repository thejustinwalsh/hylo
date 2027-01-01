import {readFileSync} from 'node:fs';
const [c,js,st,frames,top=60]=process.argv.slice(2);
const L=readFileSync(c,'utf8').split('\n');const J=readFileSync(js,'utf8').split('\n');
let cur,pend;const fn=[],size={};for(let i=0;i<L.length;i++){const m=/^\/\/ .*:(\d+):(\d+)$/.exec(L[i]);if(m)pend=m[1];const n=/^static SHLegacyValue (\w+)\(/.exec(L[i]);if(n&&L[i].endsWith('{')||n&&!L[i].endsWith(';'))cur=n[1].replace(/^_\d+_/,'')+'@'+pend;fn[i+1]=cur;size[cur]=(size[cur]??0)+1;}
let tot=0;const r=[];for(const l of readFileSync(st,'utf8').trim().split('\n')){const v=l.split(' ').map(Number);if(/_sh_enter\(/.test(L[v[0]-1])){tot+=v[1];r.push([v[1]/frames,fn[v[0]],size[fn[v[0]]]]);}}
r.sort((a,b)=>b[0]-a[0]);console.log('entries/frame',tot/frames);let s=0;for(const [n,f,z] of r.slice(0,+top)){s+=n;console.log(String(Math.round(n)).padStart(8),String((100*s*frames/tot).toFixed(0)+'%').padStart(5),String(z).padStart(5)+' C lines',f,(J[f.split('@')[1]-1]??'').trim().slice(0,70));}
