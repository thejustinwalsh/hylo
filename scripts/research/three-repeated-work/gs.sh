# gs.sh <name> <page> [static|hbc|stats ...] : fast variant builder (reuses objects of the last app.sh run)
set -e
. $(dirname $0)/lib.sh
name=$1 page=$2; shift 2
export HERMES=$HE HYLO_BUN=$R/hermes-apis/bun HYLO_WGPU_BUN=$W/node_modules/.bun/wgpu-bun@29.1.0/node_modules/wgpu-bun
export HYLO_TEST_FLAGS=-DHYLO_MEASURE HYLO_OUT=$B/games/$name; mkdir -p $HYLO_OUT
T=$W/packages/host/runtime/hermes/test
[ -n "$REUSE" ] || $T/game.sh $page 2>/dev/null
for k in "$@"; do case $k in
 hbc) (HYLO_BYTECODE=1 $T/app.sh macos g-$name $HYLO_OUT/game-fixed.js; cp $R/hermes-apis/macos/g-$name{,.hbc} $HYLO_OUT/) ;;
 static) ($T/app.sh macos g-$name-s $HYLO_OUT/game-fixed.js 2>/dev/null; cp $R/hermes-apis/macos/g-$name-s $HYLO_OUT/static) ;;
 nogpu-hbc) (export HYLO_NO_GPU=1 HYLO_BYTECODE=1; $T/app.sh macos g-$name-n $HYLO_OUT/game-fixed.js; cp $R/hermes-apis/macos/g-$name-n $HYLO_OUT/nogpu-hbc; cp $R/hermes-apis/macos/g-$name-n.hbc $HYLO_OUT/nogpu-hbc.hbc) ;;
 nogpu) (export HYLO_NO_GPU=1; $T/app.sh macos g-$name-s $HYLO_OUT/game-fixed.js 2>/dev/null; cp $R/hermes-apis/macos/g-$name-s $HYLO_OUT/nogpu) ;;
esac; done
