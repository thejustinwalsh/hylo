# hb.sh <rounds> names... : bytecode and JIT, instructions + cpu
cd $(dirname $0); . ./lib.sh; n=$1; shift
for x in "$@"; do [ $x.js -ot c/$x.hbc ] || hbc $x.js c/$x.hbc; done
for mode in "" 1; do for clock in instructions cpu; do
 rm -f c/h.*; r=$n; [ $clock = instructions ] && r=1
 for i in $(seq $r); do for x in "$@"; do ( [ -n "$mode" ] && export HYLO_JIT=1; HYLO_CLOCK=$clock HYLO_FRAMES=15 bin/vm c/$x.hbc >> c/h.$x ); done; done
 echo "== ${mode:+JIT }bytecode $clock"; for x in "$@"; do python3 -c "
import re,sys,statistics as s
t=open('c/h.$x').read(); m=[float(x) for x in re.findall(r'render [\d.]+ \(median ([\d.]+)',t)]; r=[float(x) for x in re.findall(r'render ([\d.]+)',t)]
print(f'{\"$x\":14} best {min(r):8.2f} median {s.median(m):8.2f}', set(re.findall(r'GPU \w+',t)))"; done; done; done
