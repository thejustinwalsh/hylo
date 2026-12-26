# gv.sh <name> <python with SRC placeholder> : apply an edit to the plain page, build no-GPU static + bytecode without pixel hashing
set -e
cd $(dirname $0)
n=$1; rm -rf pages/$n; cp -Rc pages/${PAGE:-plain} pages/$n; f=$(ls pages/$n/assets/index-*.js)
[ -z "$2" ] || python3 $2 $f
. ./env.sh
export HERMES=${HE:-$R/hermes-intl} HYLO_BUN=$R/hermes-apis/bun HYLO_WGPU_BUN=$W/node_modules/.bun/wgpu-bun@29.1.0/node_modules/wgpu-bun HYLO_OUT=$B/games/$n; mkdir -p $HYLO_OUT
$W/packages/host/runtime/hermes/test/game.sh pages/$n 2>/dev/null
python3 gcount.py games/$n/game-fixed.js
REUSE=1 bash gs.sh $n x ${KINDS:-nogpu nogpu-hbc}
