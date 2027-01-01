# game.sh <name> <page dir> : scripts + static + bytecode of the page, fixed 900 frames
set -e
. $(dirname $0)/lib.sh
export HERMES=${HE} HYLO_BUN=$R/hermes-apis/bun HYLO_WGPU_BUN=${HYLO_WGPU_BUN:-$W/node_modules/.bun/wgpu-bun@29.1.0/node_modules/wgpu-bun}
T=$W/packages/host/runtime/hermes/test
export HYLO_OUT=$B/games/$1 HYLO_TEST_FLAGS=-DHYLO_MEASURE; mkdir -p $HYLO_OUT
$T/game.sh $2
HYLO_BYTECODE=1 $T/app.sh macos game-hbc $HYLO_OUT/game-fixed.js
cp $R/hermes-apis/macos/game-hbc{,.hbc} $HYLO_OUT/
$T/app.sh macos game-static $HYLO_OUT/game-fixed.js 2>/dev/null; cp $R/hermes-apis/macos/game-static $HYLO_OUT/
