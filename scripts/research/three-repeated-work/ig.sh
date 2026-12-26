cd $(dirname $0)
for x in "$@"; do h=; case $x in *hbc) h=games/$x.hbc; esac
for i in $(seq ${N:-3}); do /usr/bin/time -l games/$x $h > c/ig.out 2>&1; python3 - "$x" <<'P'
import re,sys,json
t=open('c/ig.out',errors='replace').read()
a=json.loads(re.search(r'^TIMES (.*)$',t,re.M)[1]);a=[x or 0 for x in a]
s=sorted(a[1:]);print(f"{sys.argv[1]:18} Minstr {int(re.search(r'(\d+)\s+instructions',t)[1])//10**6} user {re.search(r'([\d.]+) user',t)[1]} frames sum {sum(a[1:]):.0f} median {s[len(s)//2]} p95 {s[int(len(s)*.95)]} p99 {s[int(len(s)*.99)]} first {a[0]} START {a[30]}",'FAILED' if 'FAILED' in t or 'page error' in t else '')
P
done; done
