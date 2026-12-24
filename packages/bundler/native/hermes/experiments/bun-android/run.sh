#!/bin/sh
# Runs Bun itself on Android, and the scene of experiment C in Bun and Hermes.
#   run.sh <Bun 1.5 for this Mac> <name of an existing emulator>
# Run ../three/run.sh first. It makes the scene.
set -eu
. "$(dirname "$0")/../target.sh"
. "$(dirname "$0")/../emulator.sh"
here="$hermes_folder/experiments/bun-android"
scene="$root/.reports/experiments/three"
out="$root/.reports/experiments/bun-android"
mkdir -p "$out"
export BUN_INSTALL_CACHE_DIR="$root/.reports/bun-android/cache"
target android
for name in ffi:"$here/ffi.ts" scene:"$scene/node.cjs"; do
  "$1" build --compile --target=bun-linux-arm64-android "${name#*:}" --outfile "$out/bun-${name%%:*}" >/dev/null
done
"$1" build --compile --aot --target=bun-linux-arm64-android "$here/ffi.ts" --outfile "$out/aot" 2>&1 | tail -1 || true
[ "$out/scene.o" -nt "$scene/scene.c" ] || $cc $cflags -fno-strict-aliasing -c "$scene/scene.c" -o "$out/scene.o"
# Without a Java process, Hermes' finalizer thread stops the program after its last line.
runner "$out" static "U(scene)" "" "$out/scene.o"
runner "$out" bytecode "" ""
$strip "$out/static" "$out/bytecode"
emulator "$2" "$out/bun-ffi" "$out/bun-scene" "$out/static" "$out/bytecode" "$scene/scene.hbc"
echo "== bun:ffi"
$adb shell $folder/bun-ffi || echo "exit $?"
echo "== scene"
for run in 1 2 3; do
  echo "Bun:               $($adb shell $folder/bun-scene)"
  echo "Bun without a JIT: $($adb shell BUN_JSC_useJIT=0 $folder/bun-scene)"
  echo "Hermes static:     $($adb shell $folder/static 2>/dev/null | head -1)"
  echo "Hermes bytecode:   $($adb shell $folder/bytecode $folder/scene.hbc 2>/dev/null | head -1)"
done
