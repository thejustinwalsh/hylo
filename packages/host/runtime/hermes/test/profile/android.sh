#!/bin/sh
# android.sh <name> [NAME=value,...]: runs the app that apk.sh made with HYLO_ID, samples its
# main thread each half millisecond, and prints the tables of profile.ts.
# The script came from game.sh with HYLO_MAP=1, in HYLO_OUT, as game-window.js or game-fixed.js.
# HYLO_APPS is the folder that app.sh wrote to. HYLO_SCRIPT is the script, and HYLO_PAGE_MAP the map of the page's script.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
bun=${HYLO_BUN:-$root/.reports/hermes-apis/bun}
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
nm=$(ls "${ANDROID_NDK_HOME:-$HOME/Library/Android/sdk/ndk/28.2.13676358}"/toolchains/llvm/prebuilt/*/bin/llvm-nm)
folder="${HYLO_APPS:-$root/.reports/hermes-apis}/android"
id="dev.hylo.hermes.test.$(echo "$1" | tr -c 'a-z0-9\n' _)"
"$adb" shell pm path "$id" >/dev/null 2>&1 || "$adb" install --no-streaming "$folder/$1.apk" >/dev/null
"$adb" shell "am force-stop $id; run-as $id rm -f files/output.txt files/samples.txt"
"$adb" shell am start -n "$id/dev.hylo.hermes.test.TestActivity" \
  --es env "HYLO_SAMPLE=0.5,HYLO_SAMPLES=/data/user/0/$id/files/samples.txt${2:+,$2}" >/dev/null
waited=0
until "$adb" shell "run-as $id cat files/output.txt" 2>/dev/null | grep -q "^USAGE\|^Uncaught"; do
  sleep 1
  waited=$((waited + 1))
  [ $waited -lt 120 ] || { echo "no end after $waited s" >&2; exit 1; }
done
"$adb" exec-out "run-as $id cat files/samples.txt" >"$folder/$1.samples"
"$adb" exec-out "run-as $id cat files/output.txt" | grep "^USAGE\|^{\|^FAILED\|^Uncaught"
script=${HYLO_SCRIPT:?}
"$bun" "$here/profile.ts" "$folder/$1.samples" "$folder" "$1" "$script" "$(dirname "$script")/game.part.map" "${HYLO_PAGE_MAP:?}" "$nm"
