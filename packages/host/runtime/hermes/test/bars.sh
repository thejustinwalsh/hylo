#!/bin/sh
# bars.sh: checks the system's bars over the play app, which must be open on the
# device that ANDROID_SERIAL names. They are hidden, a swipe from the top shows them
# for a moment without a new size for the page, and they are hidden again after the
# system's shade and after a dialog of another app.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
app=dev.hylo.hermes.test
output() { "$adb" exec-out "run-as $app cat files/output.txt"; }
page() { output | grep '^STATE' | tail -1 | sed 's/.*"page":\(\[[^]]*\]\).*/\1/'; }
resizes() { output | grep -c '^event: resize' || true; }
# What the app asks for, and what the display shows.
asked() { "$adb" shell dumpsys window windows | awk -v app="$app/" '
  /^  Window #/ { mine = index($0, app) } mine && /Requested non-default-visibility types/ { print; exit }'; }
shown() { "$adb" shell dumpsys window | grep -c "type=statusBars .*visible=true" || true; }
bad=0
fail() { echo "FAILED: $1"; bad=1; }
hidden() {
  [ "$(shown)" = 0 ] || fail "the status bar shows $1"
  echo "$1: hidden, page $(page), $(resizes) resizes"
}
size=$(page)
count=$(resizes)
width=$("$adb" shell wm size | tail -1 | sed 's/.* \([0-9]*\)x.*/\1/')
hidden "at the start"
"$adb" shell input swipe $((width / 2)) 2 $((width / 2)) 500 200
sleep 1
"$adb" exec-out screencap -p >"$root/.reports/hermes-apis/bars-swipe.png"
[ "$(page) $(resizes)" = "$size $count" ] || fail "the swipe changed the page's size"
sleep 5
hidden "after a swipe"
"$adb" shell cmd statusbar expand-notifications
sleep 2
"$adb" shell cmd statusbar collapse
sleep 2
hidden "after the shade"
"$adb" shell am start -a android.settings.panel.action.VOLUME >/dev/null 2>&1
sleep 2
"$adb" shell dumpsys activity activities | grep -m 1 topResumedActivity | grep -q $app && fail "no dialog"
"$adb" shell input keyevent KEYCODE_BACK
sleep 2
"$adb" shell dumpsys activity activities | grep -m 1 topResumedActivity | grep -q $app || fail "the app is not in front"
hidden "after a dialog"
[ "$(page) $(resizes)" = "$size $count" ] || fail "the page's size changed"
[ $bad = 0 ] && echo "bars: passed"
