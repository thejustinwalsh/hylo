#!/bin/sh
# quit.sh [times]: what an Android app does when the player leaves it or changes the phone. Its
# page asks its document something every few milliseconds, as games do in timers. The page must go
# on through a new font size, language, dark mode, rotation or size. Where it ends, as with the
# Back button, the app must not crash, and must start with what the page had saved.
# ANDROID_SERIAL names the running phone, and HYLO_KITS can name other kits of `hylo build`.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
to="$root/.reports/quit"
app=dev.hylo.hermes.test.quit.dev
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
rm -rf "$to"
mkdir -p "$to/page"
cat >"$to/page/index.html" <<'END'
<!doctype html><meta charset="utf-8"><title>Quit</title>
<style>p { font: 20px sans-serif; margin: 90px 30px }</style>
<p class="count">0</p>
<script type="module" src="./main.js"></script>
END
cat >"$to/page/main.js" <<'END'
const start = (localStorage.start = Number(localStorage.start ?? 0) + 1);
let count = 0;
setInterval(() => {
  const all = [];
  for (let i = 0; i < 50; i++) all.push(document.querySelector(".count").getBoundingClientRect().width);
  document.querySelector(".count").textContent = `start ${start}: ${count++} ${all.length}`;
}, 5);
let frames = 0;
const frame = () => requestAnimationFrame(frame, frames++);
frame();
const dark = matchMedia("(prefers-color-scheme: dark)");
setInterval(() => {
  console.log(`PAGE ${start} ${frames} ${innerWidth}x${innerHeight} ${dark.matches ? "dark" : "light"} ${navigator.language}`);
}, 250);
END
node "$root/packages/bundler/src/cli.ts" build "$to/page" --target android --dev --app-id dev.hylo.hermes.test.quit --out "$to/app" >"$to/build.txt"
"$adb" uninstall $app >/dev/null 2>&1 || true
"$adb" install "$to/app"/*.apk >/dev/null
sh() { "$adb" shell "$@"; }
sh settings put secure immersive_mode_confirmations confirmed
theme=com.android.internal.display.cutout.emulation.tall
restore() {
  sh "settings put system font_scale 1.0; settings put secure font_weight_adjustment 0; cmd uimode night no
    settings put system user_rotation 0; wm size reset; wm density reset; cmd overlay disable $theme" >/dev/null 2>&1 || true
}
trap 'restore; "$adb" uninstall $app >/dev/null' EXIT
restore
sh logcat -c
open() { sh am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -f 0x10200000 -n $app/dev.hylo.app.HyloActivity >/dev/null 2>&1; }
page() { sh logcat -d -s hylo | grep -o "PAGE .*" | tail -1 | tr -d '\r'; }
bad=0
round=0
# check <what must happen> <name> <command of the phone>
check() {
  want=$1 name=$2
  shift 2
  before=$(page)
  sh "$@" >/dev/null 2>&1 || true
  [ "$want" = "opened again" ] && { sleep 2; open; }
  sleep 4
  one=$(page)
  sleep 1
  after=$(page)
  first=$(echo "$before" | cut -d' ' -f2) now=$(echo "$after" | cut -d' ' -f2)
  if [ "$(echo "$one" | cut -d' ' -f3)" = "$(echo "$after" | cut -d' ' -f3)" ]; then got="lost: no more frames"
  elif [ "$first" = "$now" ]; then
    got="went on"
    [ "$(echo "$before" | cut -d' ' -f4)" = "$(echo "$after" | cut -d' ' -f4)" ] || got="went on in another size"
  elif [ "$now" = $((first + 1)) ]; then got=$([ "$want" = "opened again" ] && echo "$want" || echo "started again")
  else got="page $now after $first"; fi
  mark=ok
  [ "$got" = "$want" ] || { mark=FAILED bad=$((bad + 1)); }
  echo "$mark $name: $got (${before#PAGE } -> ${after#PAGE })"
  # The next one needs an app that is open.
  case $got in lost*) open; sleep 4 ;; esac
}
open
sleep 5
while [ $round -lt "${1:-1}" ]; do
  round=$((round + 1))
  check "opened again" "Back, and the launcher" input keyevent BACK
  check "went on" "a larger font" settings put system font_scale 1.3
  check "went on" "bold text" settings put secure font_weight_adjustment 300
  check "went on" "another language" cmd locale set-app-locales $app --locales de-DE
  check "went on" "a language from right to left" cmd locale set-app-locales $app --locales ar-EG
  check "went on" "dark mode" cmd uimode night yes
  check "went on in another size" "a rotation" "settings put system accelerometer_rotation 0; settings put system user_rotation 1"
  check "went on in another size" "the rotation back" settings put system user_rotation 0
  check "went on in another size" "a smaller window" wm size 1080x1500
  check "went on" "larger pixels" wm density 520
  sh "wm size reset; wm density reset; input keyevent HOME; sleep 1; am start -n com.android.settings/.Settings" >/dev/null 2>&1
  sleep 2
  open
  sleep 3
  check "went on in another size" "half of the screen" "dumpsys activity service SystemUIService WMShell splitscreen moveToSideStage \
    \$(am stack list | grep -m 1 com.android.settings | sed 's/.*taskId=\([0-9]*\).*/\1/') 1"
  check "went on in another size" "the whole screen again" am force-stop com.android.settings
  check "started again" "a new theme of the system" cmd overlay enable $theme
  check "started again" "the old theme" cmd overlay disable $theme
  check "opened again" "the system needs its memory" "input keyevent HOME; sleep 2; am kill $app"
  restore
  sleep 4
done
sh logcat -d -b main,crash,system,events >"$to/log.txt"
crashes=$(grep -c "F libc .*Fatal signal" "$to/log.txt" || true)
echo "$crashes crashes, $bad failed"
[ "$crashes" = 0 ] && [ $bad = 0 ]
