#!/bin/sh
# D: builds the app that clears a window with SDL3 and wgpu-native from Hermes.
set -eu
. "$(dirname "$0")/../target.sh"
. "$(dirname "$0")/../app.sh"
here="$hermes_folder/experiments/surface"
host="$root/packages/host/webgpu"
out="$root/.reports/experiments/surface"
gpu="$root/.reports/gpu"
mkdir -p "$out"
"$here/libraries.sh"
target ios-sim
include="-I$here -I$gpu/ios-sim/include/webgpu -F$gpu/sdl"
unit surface "$here/surface.ts" "$out" -typed -strict
$cc $cflags $include -fno-strict-aliasing -c "$out/surface.c" -o "$out/surface-unit.o"
$cc $cflags $include -c "$here/main.c" -o "$out/main.o"
for file in window surface; do $cc $cflags $include -c "$host/$file.c" -o "$out/host-$file.o"; done
$cxx $cflags -I"$here/../ffi" -std=c++17 -fno-rtti -c "$here/../ffi/probe.cpp" -o "$out/probe.o"
$cxx $cflags -std=c++17 -DHYLO_NO_MAIN '-DUNITS=U(surface)' -DINSTALL=probe_install \
  -c "$here/../runner.cpp" -o "$out/runner.o"
$cxx "$out"/*.o "$library" "$gpu/ios-sim/lib/libwgpu_native.a" $link -F"$gpu/sdl" -framework SDL3 \
  -framework Metal -framework QuartzCore -framework CoreGraphics -framework UIKit \
  -Wl,-rpath,@executable_path/Frameworks -o "$out/surface"
$strip "$out/surface"
app "$out/HyloHermes.app" "$out/surface"
mkdir -p "$out/HyloHermes.app/Frameworks"
cp -R "$gpu/sdl/SDL3.framework" "$out/HyloHermes.app/Frameworks/"
rm -rf "$out/HyloHermes.app/Frameworks/SDL3.framework/Headers"
# Ad-hoc signatures, which need no certificate.
codesign -f -s - "$out/HyloHermes.app/Frameworks/SDL3.framework" 2>/dev/null
codesign -f -s - "$out/HyloHermes.app" 2>/dev/null
echo "executable: $(stat -f %z "$out/surface") bytes; app: $(du -sk "$out/HyloHermes.app" | cut -f1) KB"
