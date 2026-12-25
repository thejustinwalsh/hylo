#!/bin/sh
# ios-background.sh [times]: background.sh for the simulator that HYLO_SIMULATOR names,
# with the play app open (HYLO_STAY=1 ios.sh play ...). It opens the system's Settings
# over the app and then the app again. It fails if a frame is drawn or much processor
# time is used in the background, if an event is missing, if the app does not draw
# after it returns or is another process, if the sound goes on, or if localStorage does
# not have the last write after the app was ended.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
to="${HYLO_APPS:-$root/.reports/hermes-apis}/ios-sim"
app=dev.hylo.hermes.test.play
times=${1:-10}
sim() { xcrun simctl "$@"; }
frames() { grep '^STATE' "$to/play.txt" | tail -1 | sed 's/.*"frames":\([0-9]*\).*/\1/'; }
# Hundredths of a second, from minutes:seconds.hundredths.
ticks() { ps -o time= -p "$pid" | awk -F: '{ print ($1 * 60 + $2) * 100 }'; }
open() { sim launch "$HYLO_SIMULATOR" "$1" | sed 's/.*: //'; }
bad=0
fail() { echo "FAILED: $1"; bad=1; }
pid=$(open $app)
i=0
while [ $i -lt "$times" ]; do
  i=$((i + 1))
  open com.apple.Preferences >/dev/null
  sleep 2
  before=$(frames)
  from=$(ticks)
  sleep 2
  used=$(($(ticks) - from))
  [ "$(frames)" = "$before" ] || fail "frames in the background"
  [ $used -le 10 ] || fail "$used hundredths of a second of processor time in 2 s"
  [ "$(open $app)" = "$pid" ] || { fail "the app ended"; break; }
  sleep 2
  after=$(frames)
  [ "$after" -gt $((before + 10)) ] || fail "no frames after the return"
  sim io "$HYLO_SIMULATOR" screenshot "$to/return$i.png" >/dev/null 2>&1
  echo "$i: $before frames at the end, $used/100 s used in 2 s, then $((after - before)) frames"
done
grep '^event: visibilitychange\|while hidden\|FAILED\|Uncaught' "$to/play.txt" | sort | sed 's/ at .*//;s/, .*//;s/^[0-9]* frames/N frames/' | uniq -c
sed -n 's/.*while hidden, \([0-9.]*\) s of sound.*/\1/p' "$to/play.txt" | sort -n | tail -1 | awk '
  { print "at most " $1 " s of sound while hidden"; if ($1 > 0.5) exit 1 }' || fail "the sound went on"
for event in blur pagehide pageshow focus "visibilitychange hidden" "visibilitychange visible"; do
  [ "$(grep -c "^event: $event" "$to/play.txt")" -ge "$times" ] || fail "$event is missing"
done
# A write in the last event, and then no time for the app to end by itself.
hides=$(grep -c "^event: visibilitychange hidden" "$to/play.txt")
open com.apple.Preferences >/dev/null
sleep 2
sim terminate "$HYLO_SIMULATOR" $app
HYLO_KEEP=1 HYLO_STAY=1 "$here/ios.sh" play "^starts:"
saved=$(grep '^starts:' "$to/play.txt")
echo "$saved"
case $saved in *"hides: $((hides + 1))") ;; *) fail "localStorage lost its last write" ;; esac
[ $bad = 0 ] && echo "background: passed"
