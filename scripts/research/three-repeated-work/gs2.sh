cd $(dirname $0); . ./env.sh; B0=$PWD; export HYLO_MINIFY=0; B=p.mat,p.sph,p.look,p.key,p.pipe,p.uni,p.render,p.bind
python3 skip.py three-skip $B && THREE=three-skip $R/hermes-apis/bun page.ts ../match-3d pages/src-skip && PAGE=src-skip KINDS="nogpu nogpu-hbc" bash gv.sh s-skip ""
grep -c 'const P_uni.* = true' games/s-skip/game-fixed.js
# with a real GPU, the test's own pixel hashes stay in
for v in none skip; do rm -rf games/px-$v; mkdir -p games/px-$v; (export HERMES=$R/hermes-intl HYLO_BUN=$R/hermes-apis/bun HYLO_WGPU_BUN=$W/node_modules/.bun/wgpu-bun@29.1.0/node_modules/wgpu-bun HYLO_OUT=$B0/games/px-$v; $W/packages/host/runtime/hermes/test/game.sh pages/src-$v 2>/dev/null; REUSE=1 bash gs.sh px-$v x static); done
