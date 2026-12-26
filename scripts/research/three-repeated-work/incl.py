# incl.py <sample file> [n]: inclusive samples by JS function (main thread), recursion counted once
import re,sys
f=open(sys.argv[1],errors='replace').read(); n=int(sys.argv[2]) if len(sys.argv)>2 else 60
inc={};stack=[];main=False;root=0
for l in f.split('\n'):
    if re.match(r'^    \d+ Thread',l): main='main-thread' in l or 'Main' in l; stack=[]; continue
    if 'Total number in stack' in l: break
    m=re.match(r'^([ +!:|]*)(\d+) (.*?)  \(in',l)
    if not m or not main: continue
    d=len(m[1]);c=int(m[2]);s=m[3]
    while stack and stack[-1][0]>=d: stack.pop()
    names=[x[1] for x in stack]
    if not stack: root+=c
    if s not in names: inc[s]=inc.get(s,0)+c
    stack.append((d,s))
print('root',root)
for s,c in sorted(inc.items(),key=lambda x:-x[1])[:n]:
    print(f'{c:6} {100*c/root:5.1f}%  {s[:110]}')
