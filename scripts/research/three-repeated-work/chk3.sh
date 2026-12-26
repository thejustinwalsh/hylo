cd $(dirname $0); python3 skip.py three-dyn; THREE=three-dyn node bundle2.mjs scene3.src.js scene3p.js
(echo 'globalThis.print=console.log;globalThis.mode=process.env.HYLO_MODE;globalThis.frames=+(process.env.HYLO_FRAMES??40);'; cat scene3p.js)>c/scene3p.cjs
A=p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind,p.sort
for b in ${BASES:-all few none}; do for m in $b $b,p.mat $b,p.sph $b,p.look $b,p.key $b,p.pipe $b,p.uni $b,p.render $b,p.bind $b,p.sort $b,$A; do HYLO_MODE=$m HYLO_FRAMES=15 node c/scene3p.cjs 2>&1 | grep -v '^$' | head -3 | cut -c1-260 | sed 's/.*render/render/'; done; done
