#!/bin/sh
# open.sh ios-sim|android: window.open() gives null, as for a window that a browser blocks, and
# a page that nobody touched opens nothing. It builds the page with `hylo build`, so HYLO_KITS
# can name other kits. HYLO_SIMULATOR or ANDROID_SERIAL names the running phone.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
to="$root/.reports/open"
app=dev.hylo.hermes.test.open
rm -rf "$to"
mkdir -p "$to/page"
cat >"$to/page/index.html" <<'END'
<!doctype html><meta charset="utf-8"><title>Open</title>
<script type="module" src="./main.js"></script>
END
cat >"$to/page/main.js" <<'END'
const given = [[], [""], ["about:blank", "_blank"], ["https://example.com/"], ["other:address"]].map((words) => window.open(...words));
console.log(given.every((window) => window === null) ? "open: all null" : `open: FAILED ${given}`);
END
wait_for() {
  waited=0
  until "$@" | grep -q "open: "; do
    sleep 1
    waited=$((waited + 1))
    [ $waited -lt 40 ] || return 0
  done
}
case $1 in
ios-sim)
  node "$root/packages/bundler/src/cli.ts" build "$to/page" --target ios --app-id $app --out "$to/app" >"$to/build.txt"
  xcrun simctl install "$HYLO_SIMULATOR" "$to/app"/*.app
  : >"$to/log.txt"
  xcrun simctl launch --console-pty --terminate-running-process "$HYLO_SIMULATOR" $app >"$to/log.txt" 2>&1 &
  wait_for cat "$to/log.txt"
  # Another app would be in front, and this one would be asleep.
  sleep 2
  xcrun simctl spawn "$HYLO_SIMULATOR" launchctl list | grep -q "$app" || echo "the app ended" >>"$to/log.txt"
  xcrun simctl uninstall "$HYLO_SIMULATOR" $app
  ;;
android)
  adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
  node "$root/packages/bundler/src/cli.ts" build "$to/page" --target android --dev --app-id $app --out "$to/app" >"$to/build.txt"
  "$adb" install "$to/app"/*.apk >/dev/null
  "$adb" logcat -c
  "$adb" shell am start -S -n $app.dev/dev.hylo.app.HyloActivity >/dev/null
  wait_for "$adb" logcat -d -s hylo
  sleep 2
  "$adb" logcat -d -s hylo >"$to/log.txt"
  "$adb" shell dumpsys activity activities | grep -m 1 topResumedActivity | grep -q $app || echo "another app is in front" >>"$to/log.txt"
  "$adb" uninstall $app.dev >/dev/null
  ;;
esac
grep -E "open:|the app ended|another app" "$to/log.txt" | sed "s/^/$1: /"
grep -q "open: all null" "$to/log.txt" && ! grep -qE "the app ended|another app" "$to/log.txt"
