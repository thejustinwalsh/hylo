#!/bin/sh
# ios.sh <name> [NAME=value,...]: as android.sh, for a program that app.sh made for ios-sim
# with HYLO_TEST_FLAGS=-DHYLO_MEASURE, in the running simulator that HYLO_SIMULATOR names.
# HYLO_SCRIPT, HYLO_PAGE_MAP and HYLO_APPS are as there. HYLO_PLAIN=1 only measures.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
bun=${HYLO_BUN:-$root/.reports/hermes-apis/bun}
folder="${HYLO_APPS:-$root/.reports/hermes-apis}/ios-sim"
id="dev.hylo.hermes.test.$(printf %s "$1" | tr -c 'a-zA-Z0-9' -)"
[ -n "${HYLO_KEEP:-}" ] || "$here/../ios.sh" "$1"
data=$(xcrun simctl get_app_container "$HYLO_SIMULATOR" "$id" data)
sample=
[ -n "${HYLO_PLAIN:-}" ] || sample="HYLO_SAMPLE=0.5,HYLO_SAMPLES=$data/tmp/samples.txt"
HYLO_KEEP=1 HYLO_WAIT=120 HYLO_ENV="$sample${2:+,$2}" "$here/../ios.sh" "$1" "^USAGE|^Uncaught" |
  grep "^USAGE\|^{\|^FAILED\|^Uncaught\|^no \"\|^slow\|^CPU"
[ -z "${HYLO_PLAIN:-}" ] || exit 0
cp "$data/tmp/samples.txt" "$folder/$1.samples"
script=${HYLO_SCRIPT:?}
"$bun" "$here/profile.ts" "$folder/$1.samples" "$folder" "$1" "$script" "$(dirname "$script")/game.part.map" "${HYLO_PAGE_MAP:?}" nm
