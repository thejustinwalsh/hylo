#!/bin/sh
# One game and one host, with the presets of Bun on macOS (no window shows) and
# of Hermes on iOS. Only the bundler's conditions differ.
#   run.sh <Bun 1.5 for this Mac>
set -eu
. "$(dirname "$0")/../target.sh"
. "$(dirname "$0")/../app.sh"
. "$(dirname "$0")/../simulator.sh"
bun=$1
here="$hermes_folder/experiments/presets"
host="$root/packages/host/webgpu"
out="$root/.reports/experiments/presets"
mkdir -p "$out"

"$bun" build "$here/app.ts" --target=bun --conditions=macos --outfile="$out/bun-macos.js" >/dev/null
"$bun" build "$here/app.ts" --target=browser --format=iife --conditions=hermes --conditions=ios \
  --outfile="$out/hermes-ios.js" >/dev/null
echo "Lines that name what only one preset may use:"
for name in bun-macos hermes-ios; do
  for word in bun:ffi 'Bun\.' hyloCalls hyloFrame '"macOS"' '"iOS"'; do
    printf '  %s %s: %s\n' "$name" "$word" "$(grep -c -- "$word" "$out/$name.js" || true)"
  done
done

"$here/../surface/libraries.sh" macos
gpu="$root/.reports/gpu/macos"
cp "$gpu/lib/libwgpu_native.dylib" "$out/"
install_name_tool -id @rpath/libwgpu_native.dylib "$out/libwgpu_native.dylib" 2>/dev/null
codesign -f -s - "$out/libwgpu_native.dylib" 2>/dev/null
clang -O2 -w -dynamiclib -I"$gpu/include/webgpu" -F"$gpu" "$host/window.c" "$host/surface.c" "$here/helper.c" \
  "$out/libwgpu_native.dylib" -framework SDL3 -Wl,-rpath,"$out" -Wl,-rpath,"$gpu" -o "$out/libhylo.dylib"
HYLO_NATIVE_LIB="$out/libhylo.dylib" "$bun" "$out/bun-macos.js"

target ios-sim
"$here/../surface/libraries.sh" ios-sim
gpu="$root/.reports/gpu/ios-sim"
include="-I$here -I$here/../ffi -I$gpu/include/webgpu -F$gpu"
"$bun" "$here/externs.ts" > "$out/externs.ts"
unit externs "$out/externs.ts" "$out" -typed -strict
unit app "$out/hermes-ios.js" "$out"
for name in externs app; do $cc $cflags $include -fno-strict-aliasing -c "$out/$name.c" -o "$out/$name.o"; done
for file in "$here/main.c" "$here/helper.c" "$host/window.c" "$host/surface.c"; do
  $cc $cflags $include -c "$file" -o "$out/c-$(basename "$file" .c).o"
done
$cxx $cflags $include -std=c++17 -fno-rtti -c "$here/../ffi/probe.cpp" -o "$out/probe.o"
$cxx $cflags -std=c++17 -DHYLO_NO_MAIN '-DUNITS=U(externs) U(app)' -DINSTALL=probe_install \
  -c "$here/../runner.cpp" -o "$out/runner.o"
$cxx "$out"/*.o "$library" "$gpu/lib/libwgpu_native.a" $link -F"$gpu" -framework SDL3 \
  -framework Metal -framework QuartzCore -framework CoreGraphics -framework UIKit \
  -Wl,-rpath,@executable_path/Frameworks -o "$out/presets" 2>/dev/null
$strip "$out/presets"
app "$out/HyloHermes.app" "$out/presets"
mkdir -p "$out/HyloHermes.app/Frameworks"
cp -R "$gpu/SDL3.framework" "$out/HyloHermes.app/Frameworks/"
codesign -f -s - "$out/HyloHermes.app/Frameworks/SDL3.framework" 2>/dev/null
codesign -f -s - "$out/HyloHermes.app" 2>/dev/null
simulator "$out/HyloHermes.app" dev.hylo.hermes.experiment "60 frames" "$out/screen.png"
