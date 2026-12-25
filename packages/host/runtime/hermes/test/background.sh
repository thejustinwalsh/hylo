#!/bin/sh
# background.sh [times]: sends the play app away (open it with a screenshot first:
# HYLO_STAY=1 apk-run.sh play <text> <picture>) and brings
# it back. It fails if a frame is drawn or much processor time is used in the
# background, if an event is missing, if the app does not draw after it returns, or
# if localStorage does not have the last write after the system ended the app.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
to="$root/.reports/hermes-apis/android"
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
bun=${HYLO_BUN:-$root/.reports/hermes-apis/bun}
app=dev.hylo.hermes.test
times=${1:-10}
output() { "$adb" exec-out "run-as $app cat files/output.txt"; }
frames() { output | grep '^STATE' | tail -1 | sed 's/.*"frames":\([0-9]*\).*/\1/'; }
ticks() { "$adb" shell cat "/proc/$pid/stat" | awk '{ print $14 + $15 }'; }
start() {
  "$adb" shell am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER \
    -f 0x10200000 -n $app/.TestActivity >/dev/null 2>&1
}
bad=0
fail() { echo "FAILED: $1"; bad=1; }
pid=$("$adb" shell pidof $app)
i=0
while [ $i -lt "$times" ]; do
  i=$((i + 1))
  "$adb" shell input keyevent KEYCODE_HOME
  sleep 1.5
  "$adb" shell dumpsys activity activities | grep -m 1 topResumedActivity | grep -q $app && fail "still in front"
  before=$(frames)
  from=$(ticks)
  sleep 2
  used=$(($(ticks) - from))
  [ "$(frames)" = "$before" ] || fail "frames in the background"
  [ $used -le 10 ] || fail "$used hundredths of a second of processor time in 2 s"
  start
  sleep 2
  [ "$("$adb" shell pidof $app)" = "$pid" ] || { fail "the app ended"; break; }
  "$adb" shell dumpsys window | grep -q "type=statusBars .*visible=true" && fail "the status bar shows after the return"
  "$adb" exec-out screencap >"$to/screen.raw"
  "$bun" "$here/screen.ts" "$to/launcher.raw" "$to/screen.raw" "$to/return$i.png" >/dev/null || fail "the picture after the return"
  after=$(frames)
  [ "$after" -gt $((before + 10)) ] || fail "no frames after the return"
  echo "$i: $before frames at the end, $used/100 s used in 2 s, then $((after - before)) frames"
done
output | grep '^event: visibilitychange\|while hidden\|FAILED\|Uncaught' | sort | sed 's/ at .*//;s/, .*//' | uniq -c
# The game has a context for sound once somebody touched the page.
output | sed -n 's/.*while hidden, \([0-9.]*\) s of sound.*/\1/p' | sort -n | tail -1 | awk '
  { print "at most " $1 " s of sound while hidden"; if ($1 > 0.5) exit 1 }' || fail "the sound went on"
for event in blur pagehide pageshow focus "visibilitychange hidden" "visibilitychange visible"; do
  [ "$(output | grep -c "^event: $event")" -ge "$times" ] || fail "$event is missing"
done
# A write in the last event, and then no time for the app to end by itself.
"$adb" shell input keyevent KEYCODE_HOME
sleep 1
"$adb" shell am kill $app
"$adb" shell am force-stop $app
start
sleep 8
saved=$(output | grep '^starts:' | tail -1)
echo "$saved"
[ "$saved" = "starts: 1 hides: $((times + 1))" ] || fail "localStorage lost its last write"
[ $bad = 0 ] && echo "background: passed"
