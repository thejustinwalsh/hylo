#!/bin/sh
# apk-run.sh <name> <text to wait for> [screenshot]: runs the app of apk.sh on the
# device that ANDROID_SERIAL names, and prints what it printed.
# HYLO_KEEP=1 keeps the data of the last run.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
to="$root/.reports/hermes-apis/android"
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
: "${ANDROID_SERIAL:?the device}"
app=dev.hylo.hermes.test
if [ -n "${HYLO_KEEP:-}" ]; then
  "$adb" shell am force-stop $app
  "$adb" shell "run-as $app rm -f files/output.txt"
else
  "$adb" uninstall $app >/dev/null 2>&1 || true
  "$adb" install --no-streaming "$to/$1.apk" >/dev/null 2>&1
fi
"$adb" logcat -c
"$adb" shell am start -n $app/.TestActivity >/dev/null
waited=0
until "$adb" shell "run-as $app cat files/output.txt" 2>/dev/null | grep -qE "$2"; do
  sleep 1
  waited=$((waited + 1))
  if [ $waited -ge "${HYLO_WAIT:-45}" ]; then
    echo "no \"$2\" after $waited s"
    "$adb" logcat -d -v brief '*:E' | grep -E "DEBUG|AndroidRuntime|SDL|hylo" | cut -c1-300 | tail -30
    break
  fi
done
[ -z "${3:-}" ] || "$adb" exec-out screencap -p >"$3"
"$adb" exec-out "run-as $app cat files/output.txt" | grep -v "^s_gl"
