import sys,re
f=sys.argv[1]; s=open(f).read()
s=s.replace('new Set([10, 100, 300])','new Set([])') if len(sys.argv)<3 else s
a=re.search(r'const from = realNow\(\);\n(\s*)call\(time\);\n\s*const ms = realNow\(\) - from;',s); assert a
s=s[:a.start()]+'const from = realNow(), _i = hyloCount(0), _c = hyloCount(1); call(time); (globalThis._I ??= [])[frame2] = (globalThis._I[frame2] ?? 0) + hyloCount(0) - _i; (globalThis._C ??= [])[frame2] = (globalThis._C[frame2] ?? 0) + hyloCount(1) - _c; const ms = realNow() - from;'+s[a.end():]
b=re.search(r'console\.log\("TIMES " \+ JSON\.stringify\((\w+)\)\);',s); assert b
s=s[:b.end()]+' console.log("INSTR " + JSON.stringify(_I)); console.log("CYCLES " + JSON.stringify(_C)); if (globalThis._N) console.log("COUNTS " + JSON.stringify(_N));'+s[b.end():]
open(f,'w').write(s)
