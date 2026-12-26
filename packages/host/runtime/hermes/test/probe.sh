#!/bin/sh
# probe.sh ios-sim|android: paints the pages of blitz-dom/probe-pages.ts in an app, one after the
# other. It fails if the app ends before the last page, or if a page lost its picture.
# app.sh, ios.sh and apk-run.sh say what they need. HYLO_WAIT is the time limit in seconds.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
to="$root/.reports/probe"
mkdir -p "$to/files"
cp "$root/node_modules/three/examples/fonts/ttf/kenpixel.ttf" "$to/files/probe.ttf"
HYLO_FOR=phone "${HYLO_BUN:-$root/.reports/hermes-apis/bun}" "$here/../bundle.ts" "$here/probe.ts" "$to/probe.js"
export HYLO_BYTECODE=1 HYLO_WAIT="${HYLO_WAIT:-300}"
"$here/app.sh" "$1" probe "$to/probe.js"
ends="probe done|Uncaught"
case $1 in
  ios-sim) HYLO_FILES_FROM="$to/files" "$here/ios.sh" probe "$ends" >"$to/$1.txt" ;;
  android)
    "$here/apk.sh" probe "$to/files"
    "$here/apk-run.sh" probe "$ends" >"$to/$1.txt" ;;
esac
grep -E "SLOW|probe done" "$to/$1.txt" || true
lost=$(grep -c "not painted" "$to/$1.txt" || true)
if [ "$lost" != 0 ] || ! grep -q "probe done" "$to/$1.txt"; then
  grep -E -B1 "not painted|Uncaught" "$to/$1.txt" || true
  echo "$1: $lost pages lost their picture, the last page: $(grep "^PAGE" "$to/$1.txt" | tail -1)"
  exit 1
fi
