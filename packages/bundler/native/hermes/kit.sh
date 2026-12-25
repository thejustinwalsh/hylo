#!/bin/sh
# kit.sh ios-sim|ios|android release|dev [output folder]: everything of an app but the game, so that
# `hylo build` needs neither this repository's C++ and Rust nor Hermes' sources. The default
# folder is .reports/kits/<system>-<variant>, where a checkout looks for it.
#   program/   the linked program, which runs a game as bytecode, and on Android SDL and the Java code
#   objects/ libraries/ include/   to link a game that is compiled to machine code
#   bin/       Hermes' compilers and wasm2c, for this Mac
#   kit.json   the flags, and which engine it has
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
echo "0;" >"$work/empty.js"
export HYLO_RUST="${HYLO_RUST:-$root/.reports/rust/$system/libhylo_app_rust.a}"
export HYLO_APPS="$work" HYLO_KIT=1 HYLO_BYTECODE=1
[ "$variant" = release ] && export HYLO_TEST_FLAGS= || export HYLO_TEST_FLAGS=-DHYLO_DEV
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
$cc $flags "-DUNITS=U(externs) U(app)" -c "$host/main.c" -o "$new/objects/main-static.o"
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

if [ "$system" = android ]; then
  sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  gpu="$root/.reports/gpu/android"
  $strip -o "$new/program/libmain.so" "$made/libHyloApp.so"
  $strip -o "$new/program/libSDL3.so" "$gpu/lib/libSDL3.so"
  export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
  mkdir -p "$work/classes"
  PATH="$JAVA_HOME/bin:$PATH" javac -nowarn -source 11 -target 11 -cp "$sdk/platforms/android-36/android.jar:$gpu/sdl/classes.jar" \
    -d "$work/classes" "$host/android/HyloActivity.java" 2>/dev/null
  PATH="$JAVA_HOME/bin:$PATH" "$sdk/build-tools/36.0.0/d8" --release --min-api 26 --lib "$sdk/platforms/android-36/android.jar" \
    --output "$new/program" "$gpu/sdl/classes.jar" "$work"/classes/dev/hylo/app/*.class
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
  "hermes": "859a8cef",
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
