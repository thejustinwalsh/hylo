#!/bin/sh
# variant.sh <match-3d with its packages> <name> <game|three> [pass ...]: builds the
# game with these passes of the Hylo optimizer as Hermes bytecode, as Static Hermes and
# with Bun's --aot, all without audio. It prints the seconds and the program sizes.
# measure.py then times the programs in .reports/opt and compares their frames.
# HYLO_ENGINES has the engines to build. The variables of test/app.sh must be set.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
test="$root/packages/host/runtime/hermes/test"
apis="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$apis/bun}
game=$1 name=$2 scope=$3
shift 3
out="$root/.reports/opt/$name"
mkdir -p "$out"
echo "$name: $("$bun" "$here/build.ts" "$game" "$root/.reports/opt/pages/$name" "$scope" "$@" 2>/dev/null)"
(export HYLO_OUT="$out"; "$test/game.sh" "$root/.reports/opt/pages/$name")
export HYLO_TEST_FLAGS=-DHYLO_MEASURE
size() { stat -f %z "$1"; }
for engine in ${HYLO_ENGINES:-bytecode static aot}; do
  from=$(date +%s)
  case $engine in
  bytecode)
    HYLO_BYTECODE=1 "$test/app.sh" macos opt-bytecode "$out/game-fixed.js"
    cp "$apis/macos/opt-bytecode" "$apis/macos/opt-bytecode.hbc" "$out/"
    echo "  bytecode: $(size "$out/opt-bytecode.hbc") bytes, $(($(date +%s) - from)) s" ;;
  static)
    for fast in "" 1; do
      from=$(date +%s)
      HYLO_FAST=$fast "$test/app.sh" macos "opt-static$fast" "$out/game-fixed.js" 2>/dev/null
      cp "$apis/macos/opt-static$fast" "$out/"
      strip -x -o "$out/stripped" "$out/opt-static$fast" 2>/dev/null
      echo "  static${fast:+ with fast paths}: $(size "$out/stripped") bytes, $(($(date +%s) - from)) s"
    done ;;
  aot)
    "$bun" build --compile --aot --outfile "$out/opt-aot" "$out/game.bun-fixed.js" >"$out/aot.log" 2>&1 ||
      { tail -5 "$out/aot.log"; exit 1; }
    echo "  aot: $(size "$out/opt-aot") bytes, $(($(date +%s) - from)) s" ;;
  esac
done
