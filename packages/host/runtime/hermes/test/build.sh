#!/bin/sh
# Builds .reports/hermes-apis/<target>/run, which runs one script or bytecode
# file with the web APIs: build.sh macos|ios-sim|android
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
here="$root/packages/host/runtime/hermes"
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
name=$1
. "$here/test/target.sh"
target "$name"
target_system "$name"
"$here/vendor.sh"
to="$out/$name"
mkdir -p "$to"
"$bun" "$here/bundle.ts" "$here/apis/index.ts" "$to/apis.js"
unit apis "$to/apis.js" "$to"
flags="$cflags -I$here -I$out/vendor -DADA_INCLUDE_URL_PATTERN=0"
# The tests of the network use a server of this Mac without a certificate. No app can.
[ "$1" != macos ] || flags="$flags -DHYLO_TEST_NET"
$cc $flags -fno-strict-aliasing -c "$to/apis.c" -o "$to/apis.o"
$cc $flags -c "$here/image.c" -o "$to/image.o"
$cc $flags '-DUNITS=U(apis)' -c "$here/main.c" -o "$to/main.o"
$cxx $flags -std=c++20 -fno-rtti -c "$here/vm.cpp" -o "$to/vm.o"
$cxx $flags -std=c++20 -fno-rtti -c "$here/wasm.cpp" -o "$to/wasm.o"
$cxx $flags -std=c++20 -c "$here/native.cpp" -o "$to/native.o"
$cxx $flags -std=c++20 -c "$here/system-$system.cpp" -o "$to/system.o"
$cxx $flags -std=c++20 $arc -c "$here"/net-$system.* -o "$to/net.o"
$cxx $flags -std=c++20 $arc -c "$here"/stream-$system.* -o "$to/stream.o"
if [ "$system" = android ]; then
  $cxx $flags -std=c++20 -fno-rtti -c "$here/intl-android.cpp" -o "$to/intl.o"
else
  # The system has Swift's own libraries.
  $swift -O -parse-as-library -runtime-compatibility-version none -emit-object "$here/intl-apple.swift" -o "$to/intl.o"
fi
[ -f "$to/ada.o" ] || $cxx $flags -std=c++20 -c "$out/vendor/ada.cpp" -o "$to/ada.o"
$cxx "$to/main.o" "$to/apis.o" "$to/image.o" "$to/vm.o" "$to/wasm.o" "$to/native.o" "$to/system.o" "$to/net.o" "$to/stream.o" "$to/intl.o" "$to/ada.o" "$library" $link -o "$to/run"
