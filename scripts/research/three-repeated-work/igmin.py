# ig.py <rounds> <programs under games/>: whole-process instructions, then frame times (median per frame over the rounds)
import re,sys,json,subprocess,statistics as st
n=int(sys.argv[1]); P=sys.argv[2:]; R={p:[] for p in P}
for i in range(n):
    for p in P[::1 if i%2==0 else -1]:
        a=['/usr/bin/time','-l','games/'+p]+(['games/'+p+'.hbc'] if p.endswith('hbc') else [])
        import os
        t=subprocess.run(a,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,env={**os.environ,**({'HYLO_JIT':'1'} if '@jit' in p else {})}).stdout.decode(errors='replace')
        m=re.search(r'^TIMES (.*)$',t,re.M)
        if not m or 'FAILED' in t or 'page error' in t: sys.exit(p+' failed\n'+t[-1500:])
        instr=int(re.search(r'(\d+)\s+instructions',t)[1])/1e6
        cnt=[[x or 0 for x in json.loads(re.search(r'^'+w+r' (.*)$',t,re.M)[1])] for w in ('INSTR','CYCLES')] if 'INSTR ' in t else [[0],[0]]
        state='\n'.join(re.findall(r'^(?:game:|text:|frame \d+:).*$',t,re.M))
        R[p].append(([x or 0 for x in json.loads(m[1])],instr,state,float(re.search(r'([\d.]+) user',t)[1]),cnt))
b=None
for p in P:
    r=R[p]; f=[min(x) for x in zip(*(q[0] for q in r))]; s=sorted(f[1:]); ins=st.median(sum(q[4][0][1:]) for q in r)/1e6; cyc=sum(min(x) for x in list(zip(*(q[4][1] for q in r)))[1:])/1e6; mi=st.median(st.median(x) for x in zip(*(q[4][0][100:] for q in r)))/1e6; tot=sum(f[1:]); b=b or (ins,tot,r[0][2],cyc,mi)
    k=lambda q:s[int(len(s)*q)]
    print(f'{p:34} Minstr {ins:8.0f} {100*(ins/b[0]-1):+5.1f}%  median frame {mi:5.2f} {100*(mi/b[4]-1):+5.1f}%  Mcycles {cyc:6.0f} {100*(cyc/b[3]-1):+5.1f}%  frames {tot:6.0f} ms {100*(tot/b[1]-1):+5.1f}%  median {k(.5):.2f} p95 {k(.95):.2f} p99 {k(.99):.2f} worst {s[-1]:.0f}', '' if r[0][2]==b[2] else 'OTHER STATE',flush=True)
