# modes.py <static|hbc|jit|node> <instructions|cpu|cycles> <rounds> <program> mode mode ...
import sys,os,re,subprocess,statistics as st
eng,clock,n,prog=sys.argv[1],sys.argv[2],int(sys.argv[3]),sys.argv[4]; M=sys.argv[5:]; R={i:[] for i in range(len(M))}
fr=os.environ.get('HYLO_FRAMES','12')
for k in range(n):
    for i in (range(len(M)) if k%2==0 else reversed(range(len(M)))):
        cmd={'static':['bin/'+prog],'hbc':['bin/vm','c/'+prog+'.hbc'],'jit':['bin/vm','c/'+prog+'.hbc'],'node':['node','c/'+prog+'.cjs']}[eng]
        t=subprocess.run(cmd,env={**os.environ,'HYLO_MODE':M[i],'HYLO_CLOCK':clock,'HYLO_FRAMES':fr,**({'HYLO_JIT':'1'} if eng=='jit' else {})},capture_output=True,text=True).stdout
        u=re.search(r'update ([\d.]+) \(median ([\d.]+)\), render ([\d.]+) \(median ([\d.]+)\)',t); assert u,(M[i],t[-500:])
        R[i].append((float(u[1]),float(u[2]),float(u[3]),float(u[4]),re.search(r'GPU \w+',t)[0]))
b=None
print(f'{eng} {clock}, {n} rounds of {fr} frames, load {os.getloadavg()[0]:.0f}')
for i,m in enumerate(M):
    r=R[i]; best=min(x[2] for x in r); med=st.median(x[3] for x in r); ub=min(x[0] for x in r); um=st.median(x[1] for x in r); b=b or (best,med,ub,um)
    print(f'{m[:60]:60} update {ub:6.2f} render best {best:7.2f} {100*(best/b[0]-1):+6.1f}%  median {med:7.2f} {100*(med/b[1]-1):+6.1f}%  update+render median {um+med:7.2f} {100*((um+med)/(b[1]+b[3])-1):+6.1f}%  {r[0][4]}',flush=True)
