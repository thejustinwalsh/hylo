// sites.mjs <c> <js> <sites> <frames> [top]: cost per operation, per property, per place
import {readFileSync} from 'node:fs';
const [c,js,st,frames,top=45]=process.argv.slice(2);
const L=readFileSync(c,'utf8').split('\n'), J=readFileSync(js,'utf8').split('\n');
const S=readFileSync(st,'utf8').trim().split('\n').map(l=>l.split(' ').map(Number));
const fn=[];let cur='',pend='';
for(let i=0;i<L.length;i++){const m=/^\/\/ .*:(\d+):(\d+)$/.exec(L[i]); if(m) pend=m[1]; const n=/^static SHLegacyValue (\w+)\(/.exec(L[i]); if(n){cur=n[1].replace(/^_\d+_/,'')+'@'+pend;} fn[i+1]=cur;}
const T=1/1000/ +frames; // ns -> us per frame
const K=["own, other class","proto 1, cached","proto 1, uncached","deeper proto","getter","absent","no object","host"],kinds={},kp={};
const ops={},props={},places={},fns={};
const add=(o,k,n,m,t)=>{const e=o[k]??=[0,0,0];e[0]+=n;e[1]+=m;e[2]+=t};
let total=0;
for(const [l,n,m,t,...k] of S){const s=L[l-1]; const op=/_sh_ljs_(\w+)\(shr/.exec(s)?.[1]; const p=/\/\*(.*?)\*\//.exec(s)?.[1]??'';
 total+=t; add(ops,op,n,m,t); if(p) add(props,op.slice(0,9)+' .'+p,n,m,t); add(places,fn[l]+' '+op.slice(0,12)+' .'+p,n,m,t); if(op.startsWith('get_by_id_rjs')) for(let i=0;i<8;i++) if(k[2*i]) {add(kinds,K[i],k[2*i],0,k[2*i+1]); add(kp,K[i]+' .'+p+'  '+fn[l],k[2*i],0,k[2*i+1]);} add(fns,fn[l],n,m,t);}
const show=(t,o,k=top)=>{console.log('\n== '+t+'  [n/frame, miss/frame, us/frame]');for(const [a,[n,m,x]] of Object.entries(o).sort((a,b)=>b[1][2]-a[1][2]).slice(0,k)) console.log(String(Math.round(n/frames)).padStart(8),String(Math.round(m/frames)).padStart(8),(x*T).toFixed(0).padStart(7),' '+a)};
console.log('timed total us/frame',(total*T).toFixed(0));
show('ops',ops);show('get_by_id misses by kind',kinds);show('misses by kind and place, without cached',Object.fromEntries(Object.entries(kp).filter(([k])=>!k.startsWith('proto 1, c'))),90);show('props',props);show('places',places);show('functions',fns);
