#!/bin/sh
# Builds .reports/hermes-apis/<target>/run, which runs one script or bytecode
# file with the web APIs: build.sh macos|ios-sim|android
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
here="$root/packages/host/runtime/hermes"
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
# target.sh finds the root from $0.
set -- "$1"
name=$1
eval "$(sed 's#^root=.*#root='"$root"'#' "$root/packages/bundler/native/hermes/experiments/target.sh")"
target "$name"
"$here/vendor.sh"
to="$out/$name"
mkdir -p "$to"
"$bun" "$here/bundle.ts" "$here/apis/index.ts" "$to/apis.js"
unit apis "$to/apis.js" "$to"
flags="$cflags -I$here -I$out/vendor -DADA_INCLUDE_URL_PATTERN=0"
$cc $flags -fno-strict-aliasing -c "$to/apis.c" -o "$to/apis.o"
$cc $flags -c "$here/image.c" -o "$to/image.o"
$cc $flags '-DUNITS=U(apis)' -c "$here/main.c" -o "$to/main.o"
$cxx $flags -std=c++20 -fno-rtti -c "$here/vm.cpp" -o "$to/vm.o"
$cxx $flags -std=c++20 -c "$here/native.cpp" -o "$to/native.o"
[ -f "$to/ada.o" ] || $cxx $flags -std=c++20 -c "$out/vendor/ada.cpp" -o "$to/ada.o"
$cxx "$to/main.o" "$to/apis.o" "$to/image.o" "$to/vm.o" "$to/native.o" "$to/ada.o" "$library" $link -o "$to/run"
