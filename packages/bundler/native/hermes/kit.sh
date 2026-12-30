#!/bin/sh
# kit.sh ios-sim|ios|android release|dev [output folder]: everything of an app but the game, so that
# `hylo build` needs neither this repository's C++ and Rust nor Hermes' sources. The default
# folder is .reports/kits/<system>-<variant>, where a checkout looks for it.
#   program/   the linked program, which runs a game as bytecode, and on Android SDL and the Java code
#   objects/ libraries/ include/   to link a game that is compiled to machine code
#   bin/       Hermes' compilers and wasm2c, for this Mac
#   kit.json   the flags, and which engine it has
#   licenses.txt  of everything in the kit, for the app
# HERMES is the engine of build-engine.sh. A dev kit needs one that was built with HERMES_DEV=1.
# app.sh says what else it needs. The Rust library is the one of rust/build.sh.
set -eu
root=$(cd "$(dirname "$0")/../../../.." && pwd)
system=$1 variant=$2
kit=${3:-$root/.reports/kits/$system-$variant}
host="$root/packages/host/runtime/hermes"
work="$root/.reports/kits/build/$system-$variant"
case $variant in release | dev) ;; *) echo "release or dev, not $variant" >&2; exit 1 ;; esac
mkdir -p "$work"
# A release kit without an explicit engine always uses the pinned mobile build.
default_release=
if [ "$variant" = release ] && [ -z "${HERMES:-}" ]; then
  here="$root/packages/bundler/native/hermes"
  "$here/toolchain.sh" --release "$system"
  export HERMES="$root/.reports/hermes-$(cut -c1-8 "$here/revision")-release"
  default_release=release
fi
echo "0;" >"$work/empty.js"
export HYLO_RUST="${HYLO_RUST:-$root/.reports/rust/$system/libhylo_app_rust.a}"
export HYLO_APPS="$work" HYLO_KIT=1 HYLO_BYTECODE=1
[ "$variant" = release ] && export HYLO_TEST_FLAGS= || export HYLO_TEST_FLAGS=-DHYLO_DEV
if [ "${HYLO_GPU_PACKETS:-}" = 1 ]; then export HYLO_TEST_FLAGS="$HYLO_TEST_FLAGS -DHYLO_GPU_PACKETS"; fi
"$host/test/app.sh" "$system" HyloApp "$work/empty.js"
. "$host/test/target.sh"
target "$system"
if [ "$variant" = dev ] && ! grep -q DEBUGGER "$h/defines" 2>/dev/null; then
  echo "A dev kit needs an engine that was built with HERMES_DEV=1. Name it in HERMES." >&2
  exit 1
fi
made="$work/$system"
new="$kit.new"
rm -rf "$new"
mkdir -p "$new/program" "$new/objects" "$new/libraries" "$new/include" "$new/bin"
flags="$cflags -DHYLO_SDL -I$host -I$root/.reports/gpu/$system/include"
# Only the static application unit uses these helpers. They depend on the exact
# VM class layout, so custom engines keep ordinary shermes operations.
revision=$(git -C "$h/source" rev-parse --verify HEAD 2>/dev/null || echo unknown)
pinned=$(cat "$root/packages/bundler/native/hermes/revision")
. "$root/packages/bundler/native/hermes/engine-stamp.sh"
install=
features=
if [ "$variant" = release ] && [ "$revision" = "$pinned" ] &&
  engine_matches "$h" "$system" "$default_release" 2>/dev/null &&
  ! grep -Eq '^#define HERMESVM_(COMPRESSED_POINTERS|BOXED_DOUBLES)' "$h/$system/libhermesvm-config.h" &&
  ! grep -Eq 'HERMES_ENABLE_DEBUGGER|HERMES_MEMORY_INSTRUMENTATION' "$h/defines"; then
  $cxx $cflags -fno-fast-math -ffp-contract=off -std=c++17 -c "$host/fast/fast.cpp" -o "$new/objects/fast.o"
  cp "$host/fast/fast.h" "$new/include/hylo-fast.h"
  install=-DHYLO_INSTALL=hylo_fast_install
  features='"fastPaths": true, "typedFloatArrays": true, "simd": true,'
elif [ -n "$default_release" ]; then
  echo "The pinned release engine failed the fast-path compatibility checks." >&2
  exit 1
elif [ "$variant" = release ]; then
  echo "Using standard Static Hermes operations for this custom VM build." >&2
fi
$cc $flags "-DUNITS=U(externs) U(app)" $install -c "$host/main.c" -o "$new/objects/main-static.o"
while read -r file; do
  case $file in */HyloApp-main.o) cp "$file" "$new/objects/main-bytecode.o" ;; *) cp "$file" "$new/objects/" ;; esac
done <"$made/kit-objects"
while read -r file; do cp "$file" "$new/libraries/"; done <"$made/kit-libraries"
for file in "$new"/objects/*.o "$new"/libraries/*.a; do $strip -S "$file" 2>/dev/null || true; done

# The headers that compiled code of a game needs: a page, a worker, and WebAssembly.
"$host/wasm/tools.sh"
cat >"$work/uses.c" <<END
#include <hermes/VM/static_h.h>
#include "native.h"
#include "poll.h"
END
if [ -n "$install" ]; then echo '#include "fast/fast.h"' >>"$work/uses.c"; fi
printf '#include "module.h"\n#include <simde/wasm/simd128.h>\n' >"$work/uses-wasm.c"
roots="$include -I$host -I$root/packages/host/workers/hermes -I$host/wasm -I$root/.reports/wabt/simde"
$cc $cflags $roots -M "$work/uses.c" "$work/uses-wasm.c" | tr -d '\\' | tr ' ' '\n' | sort -u >"$work/headers"
for each in $roots; do
  case $each in -I*) folder=${each#-I} ;; *) continue ;; esac
  while read -r file; do
    case $file in "$folder"/*) ;; *) continue ;; esac
    into="$new/include/${file#"$folder"/}"
    mkdir -p "$(dirname "$into")"
    cp "$file" "$into"
  done <"$work/headers"
done
cp "$h/host/hermesc" "$h/host/shermes" "$root/.reports/wabt/wabt/bin/wasm2c" "$new/bin/"
strip -x "$new/bin/"* 2>/dev/null || true
cp "$root/.reports/hermes-apis/vendor/event-target-shim.mjs" "$new/"
node "$root/packages/bundler/native/hermes/licenses.mjs" "$system" "$h/source" "$new/licenses.txt"

if [ "$system" = android ]; then
  gpu="$root/.reports/gpu/android"
  $strip -o "$new/program/libmain.so" "$made/libHyloApp.so"
  $strip -o "$new/program/libSDL3.so" "$gpu/lib/libSDL3.so"
  export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
  "$host/android/compile.sh" "$h/source" "$gpu/sdl/classes.jar" "$work/java"
  cp "$work/java/classes.dex" "$new/program/"
else
  cp "$made/HyloApp" "$new/program/"
  $strip "$new/program/HyloApp"
fi

# The flags without the folders of this machine.
words() { # as JSON strings
  for word in "$@"; do
    case $word in -I* | -isysroot | /*) continue ;; esac
    printf '"%s", ' "$word"
  done | sed 's/, $//'
}
lto=false
[ "$(nm "$h/$system/libhermes.a" 2>/dev/null | grep -c '^.*\.o:$')" -gt 1 ] || lto=true
cat >"$new/kit.json" <<END
{
  "system": "$system",
  "variant": "$variant",
  "hermes": "$(printf '%.8s' "$revision")",
  $features
  "linkTimeOptimization": $lto,
  "compile": [$(words $cflags -fno-strict-aliasing)],
  "link": [$(words $(cat "$made/kit-flags"))]
}
END
if grep -l "$root" "$new/kit.json" "$new"/program/* 2>/dev/null; then
  echo "FAILED: these files name a folder of this machine" >&2
  exit 1
fi
[ ! -d "$kit" ] || mv "$kit" "$kit.old$$"
mv "$new" "$kit"
rm -rf "$kit.old$$"
du -sh "$kit"/*
