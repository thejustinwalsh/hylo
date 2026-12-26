// proto.cjs <in> <out> [maxNodes]: prototype of a general guarded method inliner over a bundle, to find its upper bound.
const W='../hylo-three-passes'; const ts=require(W+'/node_modules/typescript'); const fs=require('fs');
const [,,inp,out,max='60']=process.argv; const src=fs.readFileSync(inp,'utf8'); const sf=ts.createSourceFile('a.js',src,99,true,ts.ScriptKind.JS); const K=ts.SyntaxKind, F=ts.factory;
const defs=new Map(), classes=new Map(), S={}; const stat=(k)=>S[k]=(S[k]??0)+1;
const cname=c=>c.name?.text; // name bound in scope: declaration name, or `const X = class`
(function v(n){ if(ts.isClassLike(n)){ const top=ts.isClassDeclaration(n)?n:n.parent?.parent?.parent; const name=ts.isClassDeclaration(n)?cname(n):(ts.isVariableDeclaration(n.parent)&&ts.isIdentifier(n.parent.name)?n.parent.name.text:undefined);
   const info={node:n,name,stmt:top,ext:n.heritageClauses?.[0]?.types[0]?.expression,m:new Map(),subs:[]}; n.info=info; if(name) classes.has(name)?classes.set(name,null):classes.set(name,info);
   for(const m of n.members){ if(!m.name||!ts.isIdentifier(m.name)||m.modifiers?.some(x=>x.kind===K.StaticKeyword)) continue; const l=defs.get(m.name.text)??[]; l.push({m,info}); defs.set(m.name.text,l); if(ts.isMethodDeclaration(m)) info.m.set(m.name.text,m); else info.m.set(m.name.text,null);} }
 else if(ts.isObjectLiteralExpression(n)) for(const p of n.properties) if((ts.isMethodDeclaration(p)||(ts.isPropertyAssignment(p)&&ts.isFunctionLike(p.initializer)))&&ts.isIdentifier(p.name)){ const l=defs.get(p.name.text)??[]; l.push({}); defs.set(p.name.text,l); }
 else if(ts.isBinaryExpression(n)&&n.operatorToken.kind===K.EqualsToken&&ts.isPropertyAccessExpression(n.left)&&ts.isFunctionLike(n.right)){ const l=defs.get(n.left.name.text)??[]; l.push({}); defs.set(n.left.name.text,l); }
 n.forEachChild(v);})(sf);
for(const c of classes.values()) if(c?.ext&&ts.isIdentifier(c.ext)) classes.get(c.ext.text)?.subs.push(c);
const overridden=(c,m)=>c.subs.some(s=>s.m.has(m)||overridden(s,m));
const lookup=(c,m)=>{ while(c){ if(c.m.has(m)) return c.m.get(m)?{m:c.m.get(m),info:c}:null; c=c.ext&&ts.isIdentifier(c.ext)?classes.get(c.ext.text):null;} };
const size=n=>{let c=0;(function v(x){c++;x.forEachChild(v)})(n);return c};
function shape(d){ if(d.shape!==undefined) return d.shape; return d.shape=(()=>{ const m=d.m; if(!m?.body||!d.info.name||m.asteriskToken||m.modifiers?.length||m.parameters.some(p=>p.dotDotDotToken||p.initializer||!ts.isIdentifier(p.name))) return null;
  if(size(m.body)>+max) return null; let bad=false, rets=0, writes=new Set, names=new Set(m.parameters.map(p=>p.name.text)), free=new Set;
  (function v(n){ if(n.kind===K.SuperKeyword||ts.isFunctionLike(n)||ts.isClassLike(n)||ts.isYieldExpression(n)||ts.isAwaitExpression(n)||ts.isTryStatement(n)||ts.isLabeledStatement(n)) bad=true; if(ts.isIdentifier(n)&&n.text==='arguments') bad=true; if(ts.isReturnStatement(n)) rets++;
    if(ts.isVariableDeclaration(n)) (function w(x){ if(ts.isIdentifier(x)) names.add(x.text); else if(ts.isBindingElement(x)) w(x.name); else if(ts.isBindingName(x)) x.elements.forEach(e=>e.name&&w(e.name)); })(n.name);
    if(ts.isVariableDeclarationList(n)&&!(n.flags&ts.NodeFlags.BlockScoped)) bad=true;
    if(ts.isIdentifier(n)&&!(ts.isPropertyAccessExpression(n.parent)&&n.parent.name===n)&&!(ts.isPropertyAssignment(n.parent)&&n.parent.name===n)) free.add(n.text); n.forEachChild(v);})(m.body);
  if(bad) return null; for(const x of names) free.delete(x); const st=m.body.statements, last=st.at(-1);
  const params=m.parameters.map(p=>p.name.text);
  if(st.length===1&&ts.isReturnStatement(last)&&last.expression) return {kind:'expr',e:last.expression,params,names,free};
  if(rets===0||(rets===1&&last&&ts.isReturnStatement(last))) return {kind:'block',st:last&&ts.isReturnStatement(last)?st.slice(0,-1):st,ret:last&&ts.isReturnStatement(last)?last.expression:undefined,params,names,free};
  return null; })(); }
const caps=new Map(); let uid=0;
const capture=d=>{ const k=d.info.name+'.'+d.m.name.text; if(!caps.has(k)) caps.set(k,{d,id:'__m'+caps.size}); return caps.get(k).id; };
const id=t=>F.createIdentifier(t);
function subst(node,map,self,ctx){ const v=n=>{ if(n.kind===K.ThisKeyword) return self; if(ts.isBindingElement(n)&&ts.isIdentifier(n.name)&&!n.propertyName&&!n.dotDotDotToken&&ts.isObjectBindingPattern(n.parent)&&map.has(n.name.text)) return F.createBindingElement(undefined,n.name.text,map.get(n.name.text),n.initializer&&ts.visitNode(n.initializer,v)); if(ts.isBindingElement(n)&&n.propertyName) return F.createBindingElement(n.dotDotDotToken,n.propertyName,ts.visitNode(n.name,v),n.initializer&&ts.visitNode(n.initializer,v)); if(ts.isIdentifier(n)&&map.has(n.text)&&!(ts.isPropertyAccessExpression(n.parent)&&n.parent.name===n)&&!(ts.isPropertyAssignment(n.parent)&&n.parent.name===n)){ if(ts.isShorthandPropertyAssignment(n.parent)) return n; return map.get(n.text);} if(ts.isShorthandPropertyAssignment(n)&&map.has(n.name.text)) return F.createPropertyAssignment(n.name.text,map.get(n.name.text)); return ts.visitEachChild(n,v,ctx)}; return ts.visitNode(node,v); }
const result=ts.transform(sf,[ctx=>root=>{ let fnTemps=null, cls=null;
 const temp=()=>{const n='__v'+uid++; fnTemps.push(n); return n};
 const simple=e=>ts.isNumericLiteral(e)||e.kind===K.ThisKeyword;
 function target(n){ if(!ts.isCallExpression(n)||n.questionDotToken||!ts.isPropertyAccessExpression(n.expression)||n.expression.questionDotToken||n.expression.expression.kind===K.SuperKeyword||n.arguments.some(ts.isSpreadElement)||!fnTemps) return;
   const name=n.expression.name.text, l=defs.get(name); let d; if(n.expression.expression.kind===K.ThisKeyword&&cls){ if(!overridden(cls,name)) d=lookup(cls,name); } else if(l?.length===1&&l[0].m&&ts.isMethodDeclaration(l[0].m)) d=l[0]; if(!d) return; const s=shape(d); if(!s||n.arguments.length>s.params.length+2) return; 
   const local=new Set; for(let f=n;f;f=f.parent) if(ts.isFunctionLike(f)||ts.isBlock(f)&&f.parent!==sf) f.locals?.forEach?.((_,k)=>local.add(k)); if([...s.free].some(x=>f_shadow(n,x))) return; return {d,s}; }
 // evaluates receiver, method, arguments in order; returns parts
 function parts(n){ const recvE=ts.visitNode(n.expression.expression,visit); let recv; const seq=[]; if(simple(recvE)) recv=recvE; else { const t=temp(); recv=id(t); seq.push(F.createAssignment(id(t),recvE)); }
   return {recv,seq,name:n.expression.name.text}; }
 function apply(f,recv,args){ return F.createCallExpression(id('__apply'),undefined,[id(f),recv,F.createArrayLiteralExpression(args)]); }
 function visit(n){
  if(ts.isClassLike(n)){ const o=cls; cls=n.info; const r=ts.visitEachChild(n,visit,ctx); cls=o; return r; }
  if(ts.isFunctionLike(n)&&n.body&&!ts.isArrowFunction(n)&&ts.isBlock(n.body)){ const o=fnTemps,oc=cls; if(!ts.isMethodDeclaration(n)||!ts.isClassLike(n.parent)) cls=null; fnTemps=(n.asteriskToken||ts.isConstructorDeclaration(n))?null:[]; let r=ts.visitEachChild(n,visit,ctx); const t=fnTemps; fnTemps=o; cls=oc;
    if(t?.length){ const pro=r.body.statements; const b=F.updateBlock(r.body,[F.createVariableStatement(undefined,F.createVariableDeclarationList(t.map(x=>F.createVariableDeclaration(x)),ts.NodeFlags.Let)),...pro]); r=ts.isMethodDeclaration(r)?F.updateMethodDeclaration(r,r.modifiers,r.asteriskToken,r.name,r.questionToken,r.typeParameters,r.parameters,r.type,b):ts.isFunctionDeclaration(r)?F.updateFunctionDeclaration(r,r.modifiers,r.asteriskToken,r.name,r.typeParameters,r.parameters,r.type,b):ts.isFunctionExpression(r)?F.updateFunctionExpression(r,r.modifiers,r.asteriskToken,r.name,r.typeParameters,r.parameters,r.type,b):ts.isGetAccessor(r)?F.updateGetAccessorDeclaration(r,r.modifiers,r.name,r.parameters,r.type,b):F.updateSetAccessorDeclaration(r,r.modifiers,r.name,r.parameters,b); }
    return r; }
  if(ts.isArrowFunction(n)){ const o=fnTemps; fnTemps=null; const r=ts.visitEachChild(n,visit,ctx); fnTemps=o; return r; }
  // statement forms: `x = recv.m()`, `const x = recv.m()`, `recv.m();`, `return recv.m()`
  if(ts.isBlock(n)||ts.isSourceFile(n)||ts.isCaseClause(n)){ }
  if((ts.isExpressionStatement(n)||ts.isReturnStatement(n)||(ts.isVariableStatement(n)&&n.declarationList.declarations.length===1&&n.declarationList.declarations[0].initializer&&ts.isIdentifier(n.declarationList.declarations[0].name)&&!n.modifiers))&&(ts.isBlock(n.parent)||ts.isCaseClause(n.parent))){
    const e=ts.isVariableStatement(n)?n.declarationList.declarations[0].initializer:n.expression; const t=e&&target(e);
    if(t?.s.kind==='block'&&!(ts.isVariableStatement(n)&&(n.declarationList.flags&ts.NodeFlags.BlockScoped)===0)){ stat('block'); const p=parts(e),f=temp(),c=capture(t.d); const map=new Map, pre=[], args=[];
      e.arguments.forEach((a,i)=>{ const v=ts.visitNode(a,visit), tn=temp(); pre.push(F.createExpressionStatement(F.createAssignment(id(tn),v))); args.push(id(tn)); if(i<t.s.params.length) map.set(t.s.params[i],id(tn)); }); t.s.params.forEach(x=>map.has(x)||map.set(x,F.createVoidZero()));
      const w=[...t.s.names].filter(x=>!t.s.params.includes(x)); for(const x of w){ map.set(x,id('__l'+uid++)); }
      let writesParam=false; const isNewVar=ts.isVariableStatement(n); const vn=isNewVar?n.declarationList.declarations[0].name.text:null;
      const put=x=>isNewVar?F.createExpressionStatement(F.createAssignment(id(vn),x)):ts.isReturnStatement(n)?F.createReturnStatement(x):F.createExpressionStatement(x);
      const body=t.s.st.map(s=>subst(s,map,p.recv,ctx)); const ret=t.s.ret?subst(t.s.ret,map,p.recv,ctx):F.createVoidZero();
      return [...(isNewVar?[F.createVariableStatement(undefined,F.createVariableDeclarationList([F.createVariableDeclaration(vn)],ts.NodeFlags.Let))]:[]),...p.seq.map(x=>F.createExpressionStatement(x)),F.createExpressionStatement(F.createAssignment(id(f),F.createPropertyAccessExpression(p.recv,p.name))),...pre,
       F.createIfStatement(F.createStrictEquality(id(f),id(c)),F.createBlock([...body,...(ts.isExpressionStatement(n)&&!t.s.ret?[]:[put(ret)])],true),F.createBlock([put(apply(f,p.recv,args))],true))]; } }
  const t=target(n);
  if(t?.s.kind==='expr'){ stat('expr'); const p=parts(n),f=temp(),c=capture(t.d); const map=new Map,args=[],pre=[]; n.arguments.forEach((a,i)=>{ const v=ts.visitNode(a,visit); if(simple(v)){args.push(v); if(i<t.s.params.length) map.set(t.s.params[i],v); return;} const tn=temp(); pre.push(F.createAssignment(id(tn),v)); args.push(id(tn)); if(i<t.s.params.length) map.set(t.s.params[i],id(tn)); }); t.s.params.forEach(x=>map.has(x)||map.set(x,F.createParenthesizedExpression(F.createVoidZero())));
    const all=[...p.seq,F.createAssignment(id(f),F.createPropertyAccessExpression(p.recv,p.name)),...pre]; const cond=F.createConditionalExpression(F.createStrictEquality(id(f),id(c)),undefined,F.createParenthesizedExpression(subst(t.s.e,map,p.recv,ctx)),undefined,apply(f,p.recv,args));
    return F.createParenthesizedExpression([...all,cond].reduce((a,b)=>F.createComma(a,b))); }
  return ts.visitEachChild(n,visit,ctx); }
 function f_shadow(n,x){ for(let f=n.parent;f;f=f.parent){ if(ts.isBlock(f)||ts.isCaseBlock?.(f)){ if(f.parent&&ts.isFunctionExpression(f.parent)&&f.parent.modifiers?.length&&f.parent.parent?.kind===K.ParenthesizedExpression) return false; if((f._d??=decls(f)).has(x)) return true; } if(ts.isFunctionLike(f)&&f.parameters.some(p=>p.name.getText().match(new RegExp('\\b'+x.replace(/\$/g,'\\$')+'\\b')))) return true; if((ts.isForStatement(f)||ts.isForOfStatement(f)||ts.isForInStatement(f))&&f.initializer?.getText().match(new RegExp('\\b'+x.replace(/\$/g,'\\$')+'\\b'))) return true; } return false; }
 function decls(b){ const s=new Set; for(const t of b.statements){ if(ts.isVariableStatement(t)) for(const d of t.declarationList.declarations) (d.name.getText().match(/[\w$]+/g)??[]).forEach(x=>s.add(x)); else if((ts.isFunctionDeclaration(t)||ts.isClassDeclaration(t))&&t.name) s.add(t.name.text);} return s; }
 return ts.visitNode(root,visit); }]);
let code=ts.createPrinter().printFile(result.transformed[0]);
const ds=[...caps.values()]; // capture right after each class: hoisted `let`, set after class definition
const wrap=code.match(/^[^\n]*\n\s*"use strict";/m); const at=wrap?wrap.index+wrap[0].length:0;
code=code.slice(0,at)+`\nconst __apply = Reflect.apply;\nlet ${ds.map(c=>c.id).join(', ')};\n`+code.slice(at);
// insert after class: by reparse
const s2=ts.createSourceFile('b.js',code,99,true,ts.ScriptKind.JS); const by=new Map; for(const c of ds){ const l=by.get(c.d.info.name)??[]; l.push(`${c.id} = ${c.d.info.name}.prototype.${c.d.m.name.text};`); by.set(c.d.info.name,l);} const ins=[];
(function v(n){ let nm,st; if(ts.isClassDeclaration(n)){nm=n.name?.text;st=n}else if(ts.isClassExpression(n)&&ts.isVariableDeclaration(n.parent)){nm=n.parent.name.text;st=n.parent.parent.parent} if(nm&&by.has(nm)){ins.push([st.end,'\n'+by.get(nm).join(' ')]);by.delete(nm)} n.forEachChild(v)})(s2);
ins.sort((a,b)=>b[0]-a[0]); for(const [p,t] of ins) code=code.slice(0,p)+t+code.slice(p);
fs.writeFileSync(out,code); console.log(out,S,'captured',ds.length,'not placed',by.size,'size',src.length,'->',code.length);
