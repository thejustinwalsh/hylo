# prof.sh <out> <cmd...>: self time by symbol
cd $(dirname $0); o=$1; shift
"$@" > /dev/null 2>&1 & p=$!
sleep ${D:-1.5}; sample $p ${S:-6} 1 -mayDie -file c/$o.sample > /dev/null 2>&1; wait $p
awk '/Sort by top of stack/{f=1;next} /Binary Images/{f=0} f' c/$o.sample | head -${N:-70}
