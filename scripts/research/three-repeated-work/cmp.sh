# cmp.sh <rounds> <names...> : interleaved runs of bin/<name>; best+median
cd $(dirname $0); n=$1; shift; rm -f c/r.*; uptime
for i in $(seq $n); do for x in "$@"; do HYLO_CLOCK=${CLOCK:-cpu} HYLO_FRAMES=${FR:-15} bin/$x >> c/r.$x; done; done
for x in "$@"; do python3 - $x <<'P'
import re,sys,statistics as s
t=open('c/r.'+sys.argv[1]).read()
u=[float(x) for x in re.findall(r'update ([\d.]+)',t)];r=[float(x) for x in re.findall(r'render ([\d.]+)',t)];m=[float(x) for x in re.findall(r'render [\d.]+ \(median ([\d.]+)',t)]
print(f"{sys.argv[1]:18} update {min(u):6.2f}  render best {min(r):7.2f} med-of-best {s.median(r):7.2f} med-of-med {s.median(m):7.2f}  {set(re.findall(r'hash.*',t))}")
P
done; uptime
