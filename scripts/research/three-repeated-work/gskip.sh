cd $(dirname $0); . ./env.sh; export HYLO_MINIFY=0
A=p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind,p.sort
b() { python3 skip.py three-$1 $2 && THREE=three-$1 $R/hermes-apis/bun page.ts ../match-3d pages/src-$1 && PAGE=src-$1 bash gv.sh s-$1 "" ; }
KINDS=nogpu b count count
KINDS="nogpu nogpu-hbc" b none x
KINDS="nogpu nogpu-hbc" b skipall $A
for p in mat sph look key pipe uni,p.render sort; do KINDS=nogpu b ${p%%,*} p.$p; done
