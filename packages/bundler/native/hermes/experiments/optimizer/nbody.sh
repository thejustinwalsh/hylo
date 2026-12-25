#!/bin/sh
# nbody.sh [pass ...]: nbody.ts without and with the optimizer's passes (all of them by
# default), as Hermes bytecode, Static Hermes, and Bun with and without --aot. Each
# program runs seven times, in turn. It prints the median ms, and the bodies' places.
# NBODY=nbody-helpers.ts takes the other source.
set -eu
. "$(dirname "$0")/../target.sh"
here="$hermes_folder/experiments/optimizer"
out="$root/.reports/experiments/optimizer"
bun=${HYLO_BUN:-$root/.reports/hermes-apis/bun}
mkdir -p "$out"
target macos
runner "$out" bytecode "" ""
[ $# -gt 0 ] || set -- all
"$bun" "$here/nbody-build.ts" "$out/none.js"
"$bun" "$here/nbody-build.ts" "$out/passes.js" "$@"
for name in none passes; do
  "$h/host/hermesc" -w -O -Xes6-block-scoping -emit-binary -out "$out/$name.hbc" "$out/$name.js"
  unit "$name" "$out/$name.js" "$out"
  $cc $cflags -fno-strict-aliasing -c "$out/$name.c" -o "$out/$name.o"
  runner "$out" "$name-static" "U($name)" "" "$out/$name.o"
  "$bun" build --compile --aot --outfile "$out/$name-aot" "$out/$name.js" >/dev/null 2>&1
done
: >"$out/times"
for round in 1 2 3 4 5 6 7; do
  for name in none passes; do
    echo "bytecode $name $("$out/bytecode" "$out/$name.hbc")"
    echo "static $name $("$out/$name-static")"
    echo "aot $name $("$out/$name-aot")"
    echo "jit $name $("$bun" "$out/$name.js")"
  done >>"$out/times"
done
for engine in bytecode static aot jit; do
  for name in none passes; do
    echo "$engine $name: $(grep "^$engine $name " "$out/times" | sort -n -k3 | sed -n 4p | cut -d' ' -f3-)"
  done
done
