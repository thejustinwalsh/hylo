#!/bin/sh
# app.sh macos|ios|ios-sim|android <name> <script of bundle.ts>: links the script with the
# host's window library, wgpu-native and SDL3 into .reports/hermes-apis/<target>/<name>.
# dom-library.sh and audio-library.sh build the two Rust libraries.
# On Android the program is lib<name>.so, for apk.sh. In the simulator it is one executable
# with every library in it, for ios.sh.
# HYLO_TEST_C is a C++ file that is linked too, and <file>.ts has its functions.
# HYLO_TEST_LINK is what the linker gets for a library, and HYLO_TEST_TABLES the file with its functions.
# HYLO_TEST_FLAGS are more flags for the C++ files, as -DHYLO_MEASURE, which also links
# the profiler of profile/.
# HERMES is another engine, of build-engine.sh, and HYLO_APPS the folder for its programs
# in place of .reports/hermes-apis.
# HYLO_WASM are WebAssembly files that become machine code in the program (wasm-build.ts).
# wasm-find.ts finds those of a page.
# HYLO_WORKERS are the modules of the page's workers, such as those that workers/hermes/stage.ts
# writes. Each one becomes a static unit in <name>-workers, or bytecode with HYLO_WORKERS_BYTECODE=1.
# The app finds that beside its other files. workers.cpp then takes the place of native.cpp.
# HYLO_NO_GPU=1 links WebGPU functions that do nothing (profile/no-gpu.c), in place of wgpu-native.
# On a phone it links the library of ../../one-wgpu, where Blitz paints on the game's device.
# An empty HYLO_ONE_WGPU links wgpu-native and Blitz's own library, as on macOS. one-wgpu/build-static.sh made it in .reports/one-wgpu/<target>.
# HYLO_RUST is a static library with everything of the app that is in Rust, for phones: one-wgpu
# and audio/. It takes the place of both.
# HYLO_FAST=1 compiles the app unit with the guarded Static Hermes fast paths.
# HYLO_KIT=1 leaves everything of the program but the page for ../../../../bundler/native/hermes/kit.sh:
# the lists <target>/kit-objects, kit-libraries and kit-flags say what it was linked from.
# With HYLO_BYTECODE=1 the program is bytecode in <name>.hbc, which builds fast.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
here="$root/packages/host/runtime/hermes"
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
wgpu=${HYLO_WGPU_BUN:?the folder of wgpu-bun 29.1.0}
. "$here/test/target.sh"
target "$1"
[ "$1" = macos ] || export HYLO_ONE_WGPU="${HYLO_ONE_WGPU-1}"
target_system "$1"
"$root/packages/bundler/native/hermes/experiments/surface/libraries.sh" "$1"
case $1 in ios | ios-sim) "$here/test/sdl-static.sh" "$1" ;; esac
to="${HYLO_APPS:-$out}/$1"
case "$to" in /*) ;; *) to="$root/$to" ;; esac
gpu="$root/.reports/gpu/$1"
dom="$root/.reports/blitz/$1"
program=$2
mkdir -p "$to"
"$here/vendor.sh"
flags="$cflags -DHYLO_SDL -I$here -I$out/vendor -I$gpu/include -I$gpu/include/webgpu -F$gpu -DADA_INCLUDE_URL_PATTERN=0"

new="$to/externs-new"
[ "$1" = macos ] || export HYLO_PHONE=1
more=${HYLO_TEST_C:-}
tables=${HYLO_TEST_TABLES:-${more:+"${more%.*}.ts"}}
"$bun" "$here/print-externs.ts" "$wgpu" "$new" ${tables:+"$tables"}
one=
[ -z "${HYLO_ONE_WGPU:-}" ] || one=-DHYLO_ONE_WGPU
if ! cmp -s "$new/externs.js" "$to/externs.js" || [ ! "$to/externs.o" -nt "$library" ] ||
  [ ! "$to/externs.o" -nt "$here/gpu-queue.h" ]; then
  cp "$new/externs.js" "$new/externs.h" "$to/"
  unit externs "$to/externs.js" "$to" -typed -strict
  $cc $flags -DHYLO_QUEUE_NAMES -include "$here/gpu-queue.h" -I"$to" -fno-strict-aliasing -c "$to/externs.c" -o "$to/externs.o"
fi
units='U(externs)'
app=
fast=
fast_hash=
if [ -n "${HYLO_BYTECODE:-}" ]; then
  "$h/host/hermesc" -w -O -Xes6-block-scoping -emit-binary -out "$to/$program.hbc" "$3"
else
  units="$units U(app)"
  mkdir -p "$to/$program-unit"
  if [ -n "${HYLO_FAST:-}" ]; then
    fast="-include $here/fast/fast.h"
    fast_hash=$(shasum -a 256 "$here/fast/fast.h")
    $cxx $cflags -std=c++17 -c "$here/fast/fast.cpp" -o "$to/fast.o"
  fi
  # The compiler takes minutes for a game, so it runs only when something changed.
  made="$cc $flags $fast $fast_hash ${HYLO_SHERMES:-} $(shasum -a 256 "$3")"
  if [ "$(cat "$to/$program-unit/made" 2>/dev/null)" != "$made" ] || [ ! "$to/$program-unit/app.o" -nt "$library" ]; then
    rm -f "$to/$program-unit/made"
    unit app "$3" "$to/$program-unit"
    $cc $flags $fast -fno-strict-aliasing -c "$to/$program-unit/app.c" -o "$to/$program-unit/app.o"
    printf %s "$made" >"$to/$program-unit/made"
  fi
  app="$to/$program-unit/app.o${fast:+ $to/fast.o}"
fi
native="$here/native.cpp"
if [ -n "${HYLO_WORKERS:-}" ]; then
  threads="$root/packages/host/workers/hermes"
  native="$threads/workers.cpp"
  own="$to/$program-workers"
  mkdir -p "$own"
  declare= entries= number=0
  for file in $HYLO_WORKERS; do
    worker=$(basename "$file" .ts)
    printf 'import "%s/ready.ts";\nimport "%s";\n' "$threads" "$file" >"$own/$worker-entry.ts"
    HYLO_FOR=hermes "$bun" "$here/bundle.ts" "$own/$worker-entry.ts" "$own/$worker.part" "wgpu-bun=$wgpu" \
      "/platform.ts=$threads/platform.ts" ${HYLO_BUNDLE:-}
    # The bundle is an async function. Messages start when it is done.
    sed '$ s/^})();$/})().then(() => hyloWorkerReady(), hyloWorkerReady);/' "$own/$worker.part" >"$own/$worker.js"
    if [ -n "${HYLO_WORKERS_BYTECODE:-}" ]; then
      "$h/host/hermesc" -w -O -Xes6-block-scoping -emit-async-break-check -emit-binary -out "$own/$worker" "$own/$worker.js"
      continue
    fi
    made="$cc $flags $(cat "$own/$worker.js" "$threads/polls.awk" "$threads/poll.h" | shasum -a 256)"
    if [ "$(cat "$own/$worker.made" 2>/dev/null)" != "$made" ] || [ ! "$own/$worker.o" -nt "$library" ]; then
      rm -f "$own/$worker.made"
      unit "worker$number" "$own/$worker.js" "$own"
      awk -f "$threads/polls.awk" "$own/worker$number.c" >"$own/$worker.c"
      $cc $flags -I"$threads" -fno-strict-aliasing -c "$own/$worker.c" -o "$own/$worker.o"
      printf %s "$made" >"$own/$worker.made"
    fi
    app="$app $own/$worker.o"
    declare="$declare SHUnit *sh_export_worker$number(void);"
    entries="$entries {\"$worker\", sh_export_worker$number},"
    number=$((number + 1))
  done
  cat >"$own/table.cpp" <<END
#include "native.h"
extern "C" { $declare }
struct HyloWorkerUnit { const char *name; HyloUnit unit; };
extern "C" const HyloWorkerUnit hylo_worker_units[] = {$entries {nullptr, nullptr}};
END
  $cxx $flags -std=c++20 -c "$own/table.cpp" -o "$own/table.o"
  app="$app $own/table.o"
fi
if [ -n "${HYLO_KIT:-}" ]; then
  # An app without workers has an empty table.
  threads="$root/packages/host/workers/hermes"
  native="$threads/workers.cpp"
  printf '#include "native.h"\nstruct Unit { const char *name; HyloUnit unit; };\nconst struct Unit hylo_worker_units[] = {{0, 0}};\n' >"$to/no-workers.c"
  $cc $flags -c "$to/no-workers.c" -o "$to/no-workers.o"
  app="$app $to/no-workers.o"
fi
window=
if [ "$1" != macos ]; then
  case $1 in android) phone=window-android.c ;; *) phone=window-ios.m ;; esac
  $cc $flags ${HYLO_TEST_FLAGS:-} -c "$here/window-phone.c" -o "$to/window-phone.o"
  $cc $flags -fobjc-arc -c "$here/$phone" -o "$to/window-system.o"
  app="$app $to/window-phone.o $to/window-system.o"
  window="-DHYLO_PHONE_NAMES -include $here/window-phone.h"
else
  # The desktop has it in shaders.m, with much that these tests do not need.
  echo 'void hylo_wheel_pixels(float *x, float *y) { *x *= 100, *y *= 100; }' >"$to/wheel.c"
  $cc $flags -c "$to/wheel.c" -o "$to/wheel.o"
  app="$app $to/wheel.o"
fi
$cc $flags $window -c "$here/../../webgpu/window.c" -o "$to/window.o"
for file in image.c wgpu-shim.c gpu-queue.c ../../webgpu/surface.c; do
  $cc $flags $one -DHYLO_DOM ${HYLO_TEST_FLAGS:-} -c "$here/$file" -o "$to/$(basename "$file" .c).o"
done
$cc $flags "-DUNITS=$units" ${fast:+-DHYLO_INSTALL=hylo_fast_install} -c "$here/main.c" -o "$to/$program-main.o"
$cxx $flags -std=c++20 -fno-rtti -c "$here/vm.cpp" -o "$to/vm.o"
$cxx $flags -std=c++20 -fno-rtti -c "$here/wasm.cpp" -o "$to/wasm.o"
$cxx $flags ${HYLO_TEST_FLAGS:-} -std=c++20 -c "$native" -o "$to/native.o"
$cxx $flags -std=c++20 -c "$here/system-$system.cpp" -o "$to/system.o"
$cxx $flags -std=c++20 $arc -c "$here"/net-$system.* -o "$to/net.o"
$cxx $flags ${HYLO_TEST_FLAGS:-} -std=c++20 $arc -c "$here"/stream-$system.* -o "$to/stream.o"
if [ "$system" = android ]; then
  $cxx $flags -std=c++20 -fno-rtti -c "$here/intl-android.cpp" -o "$to/intl.o"
else
  # The system has Swift's own libraries.
  $swift -O -parse-as-library -runtime-compatibility-version none -emit-object "$here/intl-apple.swift" -o "$to/intl.o"
fi
[ -f "$to/ada.o" ] || $cxx $flags -std=c++20 -c "$out/vendor/ada.cpp" -o "$to/ada.o"
if [ -n "$more" ]; then
  $cxx $flags -std=c++20 -c "$more" -o "$to/more.o"
  app="$app $to/more.o"
fi
[ -z "${HYLO_WASM:-}" ] || "$here/wasm/tools.sh"
case "${HYLO_TEST_FLAGS:-}" in *HYLO_MEASURE*)
  $cxx $cflags -std=c++20 -c "$here/test/profile/sampler.cpp" -o "$to/sampler.o"
  app="$app $to/sampler.o" ;;
esac
for file in ${HYLO_WASM:-}; do
  modules="$root/.reports/wasm-c"
  wabt="$root/.reports/wabt"
  name=$("$bun" "$here/wasm-build.ts" "$wabt/wabt/bin/wasm2c" "$file" "$modules" 3)
  if [ ! "$to/$name.o" -nt "$library" ] || [ ! "$to/$name.o" -nt "$here/wasm/module.h" ] ||
    [ ! "$to/$name.o" -nt "$here/wasm-build.ts" ]; then
    # WebAssembly rounds a * b + c twice, and an endless recursion must fill the stack.
    for each in "$modules/$name"_[0-9].c "$modules/$name-hylo.c"; do
      $cc $cflags -std=gnu11 -ffp-contract=off -fno-optimize-sibling-calls -fno-strict-aliasing ${HYLO_WASM_FLAGS:-} -I"$here/wasm" -I"$modules" -I"$wabt/simde" \
        -c "$each" -o "$to/$(basename "$each" .c).o" &
    done
    wait
    # One file, and none of the archive kind: nothing refers to the module by name.
    $cc -r -nostdlib "$to/$name"_[0-9].o "$to/$name-hylo.o" -o "$to/$name.o"
  fi
  app="$app $to/$name.o"
done
webgpu="$gpu/lib/libwgpu_native.a"
blitz="$dom/libhylo_blitz_dom.a"
[ "$1" != android ] || blitz=-lhylo_blitz_dom
[ -z "${HYLO_ONE_WGPU:-}" ] || webgpu="$root/.reports/one-wgpu/$1/libhylo_one_wgpu.a" blitz=
if [ -n "${HYLO_NO_GPU:-}" ]; then
  webgpu=
  for file in no-gpu no-gpu-rest; do
    $cc $flags -c "$here/test/profile/$file.c" -o "$to/$file.o"
    webgpu="$webgpu $to/$file.o"
  done
fi
audio=-lhylo_audio
if [ -n "${HYLO_RUST:-}" ]; then
  # Without a GPU the functions that do nothing come first.
  [ -n "${HYLO_NO_GPU:-}" ] && webgpu="$webgpu $HYLO_RUST -Wl,--allow-multiple-definition" || webgpu=$HYLO_RUST
  audio=-laaudio
fi
objects="$to/$program-main.o $app $to/externs.o $to/image.o $to/wgpu-shim.o $to/gpu-queue.o $to/window.o
  $to/surface.o $to/vm.o $to/wasm.o $to/native.o $to/system.o $to/net.o $to/stream.o $to/intl.o $to/ada.o"
kit() { # libraries, flags
  [ -n "${HYLO_KIT:-}" ] || return 0
  printf '%s\n' $objects >"$to/kit-objects"
  printf '%s\n' $1 >"$to/kit-libraries"
  printf '%s\n' $2 >"$to/kit-flags"
}
if [ "$1" = android ]; then
  kit "$library $webgpu $gpu/lib/libSDL3.so" "$link $audio -landroid -lvulkan -lm -ldl"
  # Phones with 16 KB pages need the alignment. The linker drops what neither
  # SDL_main nor JNI_OnLoad reaches.
  printf '{ global: SDL_main; JNI_OnLoad; local: *; };\n' >"$to/exports"
  $cxx $objects "$library" $webgpu -L"$gpu/lib" -lSDL3 -L"$dom" $blitz $audio ${HYLO_TEST_LINK:-} \
    $link -shared -Wl,-soname,libmain.so -Wl,-z,max-page-size=16384 -Wl,-z,defs \
    "-Wl,--version-script=$to/exports" -landroid -lvulkan -lm -ldl -o "$to/lib$program.so"
  exit
fi
kits="Metal QuartzCore CoreGraphics"
if [ "$1" = macos ]; then
  libraries="${blitz:+$dom/libhylo_blitz_dom.dylib} $dom/libhylo_audio.dylib -F$gpu -framework SDL3
    -Wl,-rpath,$gpu -Wl,-rpath,$dom"
  kits="$kits AppKit"
else
  libraries="$blitz $gpu/lib/libSDL3.a"
  [ -n "${HYLO_RUST:-}" ] || libraries="$libraries $dom/libhylo_audio.a"
  kits="$kits UIKit AVFAudio AVFoundation AudioToolbox CoreAudio CoreFoundation CoreText CoreHaptics
    CoreMotion CoreVideo CoreMedia GameController OpenGLES IOSurface Security SystemConfiguration UniformTypeIdentifiers"
fi
frameworks=
for each in $kits; do frameworks="$frameworks -framework $each"; done
kit "$library $libraries $webgpu" "$link $frameworks -liconv"
$cxx $objects "$library" ${HYLO_TEST_LINK:-} $libraries $webgpu $link $frameworks -liconv -o "$to/$program"
