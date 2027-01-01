class A { constructor(){this.t=1;this.x=2} get(){return this.t} }
class B extends A {}  class C extends B {}
const print=globalThis.print??console.log; const M=A.prototype.get, call=Function.prototype.call, apply=Reflect.apply;
const N=3e6; const now=()=>performance.now();
function T(name,f,o){ let b=1e9; for(let k=0;k<5;k++){const t=now(); f(o); b=Math.min(b,now()-t);} print(name+' '+(b/N*1e6).toFixed(1)+' ns'); }
for (const [n,o] of [['depth1',new A],['depth3',new C]]) {
T(n+' call',o=>{let s=0;for(let i=0;i<N;i++)s+=o.get();return s},o);
T(n+' guarded inline',o=>{let s=0,f;for(let i=0;i<N;i++)s+=(f=o.get)===M?o.t:f.call(o);return s},o);
T(n+' fallback .call',o=>{let s=0,f;for(let i=0;i<N;i++)s+=(f=o.get)===call?o.t:f.call(o);return s},o);
T(n+' fallback checked .call',o=>{let s=0,f,c;for(let i=0;i<N;i++)s+=(f=o.get)===call?o.t:(c=f.call)===call?f.call(o):apply(f,o,[]);return s},o);
T(n+' fallback apply',o=>{let s=0,f;for(let i=0;i<N;i++)s+=(f=o.get)===call?o.t:apply(f,o,[]);return s},o);
T(n+' fallback read again',o=>{let s=0,f;for(let i=0;i<N;i++)s+=(f=o.get)===call?o.t:o.get();return s},o);
}
T('empty',o=>{let s=0;for(let i=0;i<N;i++)s+=o.t;return s},new A);
const arr=[1,2,3,4,5,6,7,8]; 
T('for of 8',a=>{let s=0;for(let i=0;i<N/8;i++)for(const x of a)s+=x;return s},arr);
T('index 8',a=>{let s=0;for(let i=0;i<N/8;i++)for(let j=0;j<a.length;j++){const x=a[j];s+=x;}return s},arr);
T('for of 1 (per loop)',a=>{let s=0;for(let i=0;i<N;i++)for(const x of a)s+=x;return s},[1]);
T('index 1 (per loop)',a=>{let s=0;for(let i=0;i<N;i++)for(let j=0;j<a.length;j++){const x=a[j];s+=x;}return s},[1]);
T('Math.imul',a=>{let s=1;for(let i=0;i<N;i++)s=Math.imul(s^i,2654435761);return s},0);
T('imul inline',a=>{let s=1,t;for(let i=0;i<N;i++)s=((t=s^i)&65535)*2654435761+((t>>>16)*31153<<16)|0;return s},0);
T('Math.max',a=>{let s=1;for(let i=0;i<N;i++)s=Math.max(s,i);return s},0);
T('max inline',a=>{let s=1;for(let i=0;i<N;i++)s=s>i?s:i;return s},0);
T('charCodeAt',a=>{let s=1;for(let i=0;i<N;i++)s+=a.charCodeAt(i&7);return s},'abcdefgh');
T('forEach 8',a=>{let s=0;for(let i=0;i<N/8;i++)a.forEach(x=>{s+=x});return s},arr);
const wm=new WeakMap; const ko={}; wm.set(ko,1); const mp=new Map; mp.set(ko,1);
T('WeakMap.get',a=>{let s=0;for(let i=0;i<N;i++)s+=wm.get(a);return s},ko);
T('Map.get',a=>{let s=0;for(let i=0;i<N;i++)s+=mp.get(a);return s},ko);
T('rest 3',a=>{const f=(...p)=>p[0]+p.length;let s=0;for(let i=0;i<N;i++)s+=f(i,2,3);return s},0);
T('args 3',a=>{const f=(p,q,r)=>p+q+r;let s=0;for(let i=0;i<N;i++)s+=f(i,2,3);return s},0);
T('destructure obj',a=>{let s=0;for(let i=0;i<N;i++){const {t,x}=a;s+=t+x;}return s},new A);
class G{constructor(){this._v=1} get v(){return this._v}} T('getter',a=>{let s=0;for(let i=0;i<N;i++)s+=a.v;return s},new G);
