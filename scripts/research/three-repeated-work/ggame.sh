cd $(dirname $0); export KINDS=nogpu; bash gv.sh clean ""; HYLO_SHERMES=-fstatic-builtins bash gv.sh stat ""
for v in imul inline getter; do V=$v bash gv.sh $v gedit.py; done
HE=$(cd ..;pwd)/hermes-lookup-out bash gv.sh lk ""
