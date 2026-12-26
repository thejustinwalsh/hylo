#!/bin/sh
# emoji.sh ios-sim|android: emoji.js as an app of `hylo build`, compared with Safari on the
# same iPhone, or for Android with Chrome on the Mac.
# HYLO_KITS can name other kits. HYLO_SIMULATOR or ANDROID_SERIAL names the running phone.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
to="$root/.reports/emoji"
app=dev.hylo.hermes.test.emoji
log="$to/$1.txt"
rm -rf "$to/$1"
mkdir -p "$to/page"
cp "$here/emoji.html" "$to/page/index.html"
cp "$here/emoji.js" "$to/page/main.js"
wait_for() {
  waited=0
  until "$@" | grep -q "emoji ready"; do
    sleep 1
    waited=$((waited + 1))
    [ $waited -lt 60 ] || return 0
  done
}
safari=
case $1 in
ios-sim)
  node "$root/packages/bundler/src/cli.ts" build "$to/page" --target ios --app-id $app --out "$to/$1" >"$to/build.txt"
  xcrun simctl install "$HYLO_SIMULATOR" "$to/$1"/*.app
  : >"$log"
  xcrun simctl launch --console-pty --terminate-running-process "$HYLO_SIMULATOR" $app >"$log" 2>&1 &
  wait_for cat "$log"
  xcrun simctl io "$HYLO_SIMULATOR" screenshot "$to/$1.png" >/dev/null 2>&1
  xcrun simctl terminate "$HYLO_SIMULATOR" $app 2>/dev/null || true
  # iOS places its emoji a little lower and further right than macOS, so Safari is the measure.
  safari="$to/safari.png"
  python3 -m http.server 8486 --bind 127.0.0.1 --directory "$to/page" >/dev/null 2>&1 &
  server=$!
  trap 'kill $server' EXIT
  sleep 1
  xcrun simctl openurl "$HYLO_SIMULATOR" "http://127.0.0.1:8486/?$$"
  sleep 8
  xcrun simctl io "$HYLO_SIMULATOR" screenshot "$safari" >/dev/null 2>&1
  xcrun simctl terminate "$HYLO_SIMULATOR" com.apple.mobilesafari 2>/dev/null || true
  ;;
android)
  adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
  # Android installs only signed apps, and the build signs a debug variant itself.
  node "$root/packages/bundler/src/cli.ts" build "$to/page" --target android --dev --app-id $app --out "$to/$1" >"$to/build.txt"
  "$adb" install "$to/$1"/*.apk >/dev/null
  "$adb" shell settings put secure immersive_mode_confirmations confirmed
  "$adb" logcat -c
  "$adb" shell am start -S -n $app.dev/dev.hylo.app.HyloActivity >/dev/null
  wait_for "$adb" logcat -d -s hylo
  "$adb" exec-out screencap -p >"$to/$1.png"
  "$adb" logcat -d -s hylo >"$log"
  "$adb" shell am force-stop $app.dev
  ;;
esac
node "$here/emoji-compare.mjs" "$to/page" "$log" "$to/$1.png" "$to/$1-cells.png" $safari
