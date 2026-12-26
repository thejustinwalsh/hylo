const print=globalThis.print??console.log; const N=3e6; const now=()=>performance.now();
function T(name,f,o){ let b=1e9,r; for(let k=0;k<7;k++){const t=now(); r=f(o); b=Math.min(b,now()-t);} print(name+' '+(b/N*1e6).toFixed(1)+' ns '+r); }
T('imul K>2^31',a=>{let s=1;for(let i=0;i<N;i++)s=Math.imul(s^i,2654435761);return s},0);
T('imul K|0',a=>{let s=1;for(let i=0;i<N;i++)s=Math.imul(s^i,-1640531535);return s},0);
T('inline 48 bit',a=>{let s=1,t;for(let i=0;i<N;i++)s=((t=s^i)&65535)*2654435761+((t>>>16)*31153<<16)|0;return s},0);
T('inline 32 bit',a=>{let s=1,t;for(let i=0;i<N;i++)s=((t=s^i)&65535)*31153+(((t>>>16)*31153+(t&65535)*40503&65535)<<16)|0;return s},0);
T('inline signed',a=>{let s=1,t,l;for(let i=0;i<N;i++){t=s^i;l=(t&65535)*31153;s=(l&65535)|((((l>>>16)+(t>>>16)*31153+(t&65535)*40503)&65535)<<16);}return s},0);
T('small |0',a=>{let s=1;for(let i=0;i<N;i++)s=(s+i)|0;return s},0);
T('charCodeAt',a=>{let s=1;for(let i=0;i<N;i++)s+=a.charCodeAt(i&7);return s},'abcdefgh');
