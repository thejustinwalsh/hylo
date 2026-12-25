#!/bin/sh
# lifetimes.sh [seeds]: lifetimes.ts on this Mac. dom-library.sh macos builds its library.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
out="$root/.reports/hermes-apis"
"${HYLO_BUN:-$out/bun}" "$here/../bundle.ts" "$here/lifetimes.ts" "$out/lifetimes.js"
HYLO_TEST_FLAGS=-DHYLO_MEASURE HYLO_BYTECODE=1 "$here/app.sh" macos lifetimes "$out/lifetimes.js"
for rounds in 6 40; do
  LIFETIMES="1 $((${1:-400} + 1)) $rounds" "$out/macos/lifetimes" "$out/macos/lifetimes.hbc" 2>&1 |
    grep -v "^GC\|^QUEUE\|^CPU"
done
