set -e
. $(dirname $0)/lib.sh
n=$1; U=$R/hermes-apis/macos/g-$n-s-unit
F="-DHYLO_SDL -I$W/packages/host/runtime/hermes -I$R/hermes-apis/vendor -I$R/gpu/macos/include -I$R/gpu/macos/include/webgpu"
$cxx $cflags -std=c++20 -fno-rtti -c $B/stats.cpp -o $B/c/stats.o
$cc $cflags -fno-strict-aliasing -include $B/stats.h -c $U/app.c -o $B/c/$n-app-stats.o
M=$R/hermes-apis/macos
kits=; for k in Metal QuartzCore CoreGraphics AppKit; do kits="$kits -framework $k"; done
o=; for f in g-$n-s-main externs image wgpu-shim gpu-queue window surface vm wasm native system net stream intl ada wheel sampler no-gpu no-gpu-rest; do o="$o $M/$f.o"; done
$cxx $o $B/c/$n-app-stats.o $B/c/stats.o $HE/macos/libhermes.a $R/blitz/macos/libhylo_blitz_dom.dylib $R/blitz/macos/libhylo_audio.dylib -F$R/gpu/macos -framework SDL3 -Wl,-rpath,$R/gpu/macos -Wl,-rpath,$R/blitz/macos $link $kits -liconv -o $B/games/$n/stats
