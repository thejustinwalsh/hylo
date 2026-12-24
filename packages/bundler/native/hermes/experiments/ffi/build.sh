#!/bin/sh
# build.sh <target> <output folder> [runner source]
set -eu
. "$(dirname "$0")/../target.sh"
here="$hermes_folder/experiments/ffi"
out=$2
mkdir -p "$out"
target "$1"
unit ffi "$here/ffi.ts" "$out" -typed -strict
unit app "$here/app.js" "$out"
for name in ffi app; do $cc $cflags -I"$here" -fno-strict-aliasing -c "$out/$name.c" -o "$out/$name.o"; done
$cxx $cflags -I"$here" -std=c++17 -fno-rtti -c "$here/probe.cpp" -o "$out/probe.o"
$cxx $cflags -std=c++17 '-DUNITS=U(ffi) U(app)' -DINSTALL=probe_install -c "$here/../runner.cpp" -o "$out/runner.o"
$cxx "$out/ffi.o" "$out/app.o" "$out/probe.o" "$out/runner.o" "$library" $link -o "$out/ffi"
$strip "$out/ffi"
echo "$1 executable: $(stat -f %z "$out/ffi") bytes"
