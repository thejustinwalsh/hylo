#!/bin/sh
# gpu.sh macos|ios-sim: checks the generated calls and the bun:ffi adapter, then
# draws cube.ts with Bun on the Mac and with Hermes on the target, and compares
# the pixels. HYLO_WGPU_BUN and HYLO_THREE are the packages' folders.
# HYLO_NATIVE_LIB has the host's window library and wgpu's two, for Bun.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
packages="wgpu-bun=${HYLO_WGPU_BUN:?} three=${HYLO_THREE:?}"
"$bun" "$here/../bundle.ts" "$here/ffi.ts" "$out/ffi.js" $packages
HYLO_FOR=bun "$bun" "$here/../bundle.ts" "$here/cube.ts" "$out/cube.bun.js" $packages
"$bun" "$here/../bundle.ts" "$here/cube.ts" "$out/cube.js" $packages
"$bun" "$out/cube.bun.js" >"$out/cube.bun.txt"
HYLO_FOR=bun "$bun" "$here/../bundle.ts" "$here/queue.ts" "$out/queue.bun.js" $packages
"$bun" "$here/../bundle.ts" "$here/queue.ts" "$out/queue.js" $packages
"$bun" "$out/queue.bun.js" >"$out/queue.bun.txt"
if [ "$1" = macos ]; then
  HYLO_BYTECODE=1 "$here/app.sh" macos ffi "$out/ffi.js"
  "$out/macos/ffi" "$out/macos/ffi.hbc"
  # The writes and submits that gpu-queue.c collects.
  HYLO_BYTECODE=1 "$here/app.sh" macos queue "$out/queue.js"
  "$out/macos/queue" "$out/macos/queue.hbc" | diff "$out/queue.bun.txt" - && echo "the queue is as in Bun"
  HYLO_BYTECODE=1 "$here/app.sh" macos cube "$out/cube.js"
  "$out/macos/cube" "$out/macos/cube.hbc" >"$out/cube.$1.txt"
else
  { echo 'globalThis.testWindow = true;'; cat "$out/cube.js"; } >"$out/cube-window.js"
  "$here/app.sh" "$1" cube "$out/cube-window.js"
  "$here/simulator.sh" cube "cube done|Uncaught" "$out/cube.$1.png" >"$out/cube.$1.txt"
fi
grep -v PIXELS "$out/cube.$1.txt"
"$bun" "$here/compare.ts" "$out/cube.bun.txt" "$out/cube.$1.txt"
