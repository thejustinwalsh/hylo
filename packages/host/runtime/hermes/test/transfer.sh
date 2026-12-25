#!/bin/sh
# Builds and runs transfer.cpp on the Mac: ArrayBuffers that move between two runtimes on two
# threads without a copy. HERMES=<folder of build-engine.sh> chooses the engine.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
. "$here/target.sh"
target macos
out="$root/.reports/hermes-transfer"
mkdir -p "$out"
$cxx $cflags -std=c++17 "$here/transfer.cpp" "$library" $link -o "$out/transfer"
"$out/transfer"
