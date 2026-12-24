#!/bin/sh
# app.sh macos|ios-sim <name> <script of bundle.ts>: links the script with the
# host's window library, wgpu-native and SDL3 into .reports/hermes-apis/<target>/<name>.
# The DOM library is the one that dom-library.sh builds.
# With HYLO_BYTECODE=1 the program is bytecode in <name>.hbc, which builds fast.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
here="$root/packages/host/runtime/hermes"
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
wgpu=${HYLO_WGPU_BUN:?the folder of wgpu-bun 29.1.0}
. "$here/test/target.sh"
target "$1"
target_system "$1"
"$root/packages/bundler/native/hermes/experiments/surface/libraries.sh" "$1"
to="$out/$1"
gpu="$root/.reports/gpu/$1"
dom="$root/.reports/blitz/$1"
program=$2
mkdir -p "$to"
"$here/vendor.sh"
flags="$cflags -I$here -I$out/vendor -I$gpu/include/webgpu -F$gpu -DADA_INCLUDE_URL_PATTERN=0"

new="$to/externs-new"
"$bun" "$here/print-externs.ts" "$wgpu" "$new"
if ! cmp -s "$new/externs.js" "$to/externs.js" || [ ! -f "$to/externs.o" ]; then
  cp "$new/externs.js" "$new/externs.h" "$to/"
  unit externs "$to/externs.js" "$to" -typed -strict
  $cc $flags -I"$to" -fno-strict-aliasing -c "$to/externs.c" -o "$to/externs.o"
fi
units='U(externs)'
app=
if [ -n "${HYLO_BYTECODE:-}" ]; then
  "$h/host/hermesc" -w -O -Xes6-block-scoping -emit-binary -out "$to/$program.hbc" "$3"
else
  units="$units U(app)"
  mkdir -p "$to/$program-unit"
  unit app "$3" "$to/$program-unit"
  $cc $flags -fno-strict-aliasing -c "$to/$program-unit/app.c" -o "$to/$program-unit/app.o"
  app="$to/$program-unit/app.o"
fi
for file in image.c wgpu-shim.c ../../webgpu/window.c ../../webgpu/surface.c; do
  $cc $flags -c "$here/$file" -o "$to/$(basename "$file" .c).o"
done
$cc $flags -DHYLO_SDL "-DUNITS=$units" -c "$here/main.c" -o "$to/$program-main.o"
$cxx $flags -std=c++20 -fno-rtti -c "$here/vm.cpp" -o "$to/vm.o"
$cxx $flags -std=c++20 -c "$here/native.cpp" -o "$to/native.o"
$cxx $flags -std=c++20 -c "$here/system-$system.cpp" -o "$to/system.o"
[ -f "$to/ada.o" ] || $cxx $flags -std=c++20 -c "$out/vendor/ada.cpp" -o "$to/ada.o"
kit=UIKit
[ "$1" != macos ] || kit=AppKit
$cxx "$to/$program-main.o" $app "$to/externs.o" "$to/image.o" "$to/wgpu-shim.o" "$to/window.o" \
  "$to/surface.o" "$to/vm.o" "$to/native.o" "$to/system.o" "$to/ada.o" "$library" \
  "$dom/libhylo_blitz_dom.dylib" "$gpu/lib/libwgpu_native.a" \
  $link -F"$gpu" -framework SDL3 -framework Metal -framework QuartzCore -framework CoreGraphics \
  -framework $kit -Wl,-rpath,@executable_path/Frameworks "-Wl,-rpath,$gpu" "-Wl,-rpath,$dom" -o "$to/$program"
