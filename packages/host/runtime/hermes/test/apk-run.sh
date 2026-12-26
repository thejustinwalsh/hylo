#!/bin/sh
# apk-run.sh <name> <text to wait for> [screenshot]: runs the app of apk.sh on the
# device that ANDROID_SERIAL names, and prints what it printed.
# HYLO_KEEP=1 keeps the data of the last run. The screenshot is taken when the app
# has printed HYLO_SHOT, or else the text. It fails if the app was not in front
# before and after, or if the picture shows the launcher.
# HYLO_ENV has environment variables for the app: NAME=value,NAME=value.
# With HYLO_STAY=1 the app stays open, and nothing is printed.
# A run that fails says so, and leaves the system's whole log in <name>.logcat beside the APK.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
to="${HYLO_APPS:-$root/.reports/hermes-apis}/android"
bun=${HYLO_BUN:-$root/.reports/hermes-apis/bun}
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
: "${ANDROID_SERIAL:?the device}"
app=dev.hylo.hermes.test
ended() {
  code=$?
  [ $code = 0 ] && return
  echo "FAILED: apk-run.sh $1 ended with $code, after: $step. $to/$1.logcat has the system's log" >&2
  "$adb" logcat -b all -d -v threadtime >"$to/$1.logcat" 2>&1 || true
  "$adb" shell "dumpsys activity exit-info $app; ls -l /data/tombstones /data/anr" >>"$to/$1.logcat" 2>&1 || true
}
name=$1
step=start
trap 'ended "$name"' EXIT
in_front() {
  front=$("$adb" shell dumpsys activity activities | grep -m 1 -E "topResumedActivity|mResumedActivity" || true)
  case $front in *"$app/.TestActivity"*) ;; *)
    echo "FAILED: the app is not in front $1 the screenshot:$front"
    return 1 ;;
  esac
}
wait_for() {
  waited=0
  until "$adb" shell "run-as $app cat files/output.txt" 2>/dev/null | grep -qE "$1"; do
    sleep 1
    waited=$((waited + 1))
    if [ $waited -ge "${HYLO_WAIT:-45}" ]; then
      echo "no \"$1\" after $waited s"
      "$adb" logcat -d -v brief '*:E' | grep -E "DEBUG|AndroidRuntime|SDL|hylo" | cut -c1-300 | tail -30
      return 0
    fi
  done
}
step="the installation"
if [ -n "${HYLO_KEEP:-}" ]; then
  "$adb" shell am force-stop $app
  "$adb" shell "run-as $app rm -f files/output.txt"
else
  "$adb" uninstall $app >/dev/null 2>&1 || true
  "$adb" install --no-streaming "$to/$1.apk" >/dev/null
fi
if [ -n "${3:-}" ]; then
  "$adb" shell input keyevent KEYCODE_WAKEUP
  "$adb" shell input keyevent KEYCODE_HOME
  sleep 2
  "$adb" exec-out screencap >"$to/launcher.raw"
fi
# Android explains the full screen once to each user, in front of the first app that has it.
"$adb" shell settings put secure immersive_mode_confirmations confirmed
step="the start"
"$adb" logcat -c
"$adb" shell am start -n $app/.TestActivity ${HYLO_ENV:+--es env "$HYLO_ENV"} >/dev/null
step="the wait for the app"
bad=
if [ -n "${3:-}" ]; then
  wait_for "${HYLO_SHOT:-$2}"
  in_front before || bad=1
  "$adb" exec-out screencap >"$to/screen.raw"
  in_front after || bad=1
  "$bun" "$here/screen.ts" "$to/launcher.raw" "$to/screen.raw" "$3" || bad=1
fi
if [ -z "${HYLO_STAY:-}" ]; then
  wait_for "$2"
  step="reading what the app printed"
  "$adb" exec-out "run-as $app cat files/output.txt" | grep -v "^s_gl"
  step="the end"
fi
[ -z "$bad" ]
