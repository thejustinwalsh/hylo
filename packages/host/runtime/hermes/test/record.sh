#!/bin/sh
# record.sh <video.mp4> [seconds]: records the screen of the device that
# ANDROID_SERIAL names while play-touch.ts plays the play app, which must be open.
# It fails if the app was not in front at the start and the end, or without a match.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
bun=${HYLO_BUN:-$root/.reports/hermes-apis/bun}
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
app=dev.hylo.hermes.test
seconds=${2:-25}
in_front() { "$adb" shell dumpsys activity activities | grep -m 1 topResumedActivity | grep -q "$app/.TestActivity"; }
in_front || { echo "FAILED: the app is not in front"; exit 1; }
"$adb" shell screenrecord --bit-rate 8000000 --time-limit "$seconds" /data/local/tmp/play.mp4 &
recording=$!
sleep 1
played=0
"$bun" "$here/play-touch.ts" $((seconds - 3)) || played=1
in_front || { echo "FAILED: the app left the front"; exit 1; }
wait $recording
"$adb" pull /data/local/tmp/play.mp4 "$1" >/dev/null
exit $played
