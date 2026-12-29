#!/bin/sh
# How much of a game can become static, and what that gains.
#   run.sh <match-3d with its packages> [frame|sound|boundary|kinds|coverage]
# Long steps: each clang run on the whole of three.js takes one to three minutes.
set -eu
. "$(dirname "$0")/../target.sh"
here="$hermes_folder/experiments/lower"
fast="$root/packages/host/runtime/hermes/fast"
out="$root/.reports/experiments/lower"
packages="$root/.reports/slice/node_modules" # From ../typed/run.sh.
game=$1
part=${2:-frame}
mkdir -p "$out"
target "${TARGET:-macos}"
out="$out${TARGET:+/$TARGET}"
mkdir -p "$out"
$cxx $cflags -std=c++17 -c "$fast/fast.cpp" -o "$out/fast.o"
runner "$out" bytecode "" ""

# program <name>: one bundle as bytecode, as plain Static Hermes, and lowered.
program() {
  node "$here/bundle.mjs" "$game" "$1" "$out/$1.js"
  node "$here/kernels.mjs" mark "$out/$1.js" "$packages" "$out/$1-marked.js" "$out/$1.json"
  "$h/host/hermesc" -w -O -Xes6-block-scoping -emit-binary -out "$out/$1.hbc" "$out/$1.js"
  unit "$1" "$out/$1.js" "$out"
  unit "$1_marked" "$out/$1-marked.js" "$out"
  node "$here/kernels.mjs" patch "$out/$1_marked.c" "$out/$1.json" "$out/$1-lowered.c"
  $cc $cflags -fno-strict-aliasing -c "$out/$1.c" -o "$out/$1.o"
  $cc $cflags -fno-strict-aliasing -include "$fast/fast.h" -c "$out/$1.c" -o "$out/$1-fast.o"
  $cc $cflags -fno-strict-aliasing -include "$fast/fast.h" -c "$out/$1-lowered.c" -o "$out/$1-lowered.o"
  runner "$out" "$1-plain" "U($1)" "" "$out/$1.o"
  runner "$out" "$1-fast" "U($1)" hylo_fast_install "$out/$1-fast.o" "$out/fast.o"
  runner "$out" "$1-lowered" "U($1_marked)" hylo_fast_install "$out/$1-lowered.o" "$out/fast.o"
}
# show <name>
show() {
  [ "${TARGET:-macos}" = macos ] || { echo "Run $out/$1-* on the device."; return; }
  { echo 'globalThis.print = console.log;'; cat "$out/$1.js"; } > "$out/$1.cjs"
  echo "node:           $(node "$out/$1.cjs")"
  echo "bytecode:       $("$out/bytecode" "$out/$1.hbc")"
  echo "static:         $("$out/$1-plain")"
  echo "with fast.h:    $("$out/$1-fast")"
  echo "and kernels:    $("$out/$1-lowered")"
}
case "$part" in
  frame) program frame; show frame ;;
  sound) program soundness; show soundness ;;
  boundary)
    unit boundary_typed "$here/boundary.flow" "$out" -typed
    unit boundary "$here/boundary.js" "$out"
    for name in boundary_typed boundary; do $cc $cflags -fno-strict-aliasing -c "$out/$name.c" -o "$out/$name.o"; done
    runner "$out" boundary "U(boundary_typed) U(boundary)" "" "$out/boundary_typed.o" "$out/boundary.o"
    "$out/boundary" ;;
  kinds)
    node "$here/kinds.mjs" "$out"
    node "$here/kernels.mjs" mark "$out/kinds_plain.js" "$packages" "$out/kinds_marked.js" "$out/kinds.json"
    unit kinds_typed "$out/kinds_typed.flow" "$out" -typed
    unit kinds_plain "$out/kinds_plain.js" "$out"
    unit kinds_marked "$out/kinds_marked.js" "$out"
    node "$here/kernels.mjs" patch "$out/kinds_marked.c" "$out/kinds.json" "$out/kinds_lowered.c"
    for name in kinds_typed kinds_plain; do $cc $cflags -fno-strict-aliasing -c "$out/$name.c" -o "$out/$name.o"; done
    for name in kinds_plain kinds_lowered; do $cc $cflags -fno-strict-aliasing -include "$fast/fast.h" -c "$out/$name.c" -o "$out/$name-fast.o"; done
    runner "$out" kinds "U(kinds_typed) U(kinds_plain)" "" "$out/kinds_typed.o" "$out/kinds_plain.o"
    runner "$out" kinds-fast "U(kinds_plain) U(kinds_marked)" hylo_fast_install "$out/kinds_plain-fast.o" "$out/kinds_lowered-fast.o" "$out/fast.o"
    "$out/kinds"; echo "with fast.h, then with kernels:"; "$out/kinds-fast" ;;
  coverage)
    for name in frame game; do
      node "$here/bundle.mjs" "$game" "$name" "$out/$name.js"
      node --max-old-space-size=7000 "$here/coverage.mjs" "$out/$name.js" "$packages" "$out/$name-counted.js"
    done
    { echo 'globalThis.print = console.log; globalThis.frames = 3;'; cat "$out/frame-counted.js"; } > "$out/counted.cjs"
    node "$out/counted.cjs"
    node --max-old-space-size=7000 "$here/closed.mjs" "$out/game.js" "$packages" Vector3 Quaternion Matrix4 Euler Object3D ;;
esac
