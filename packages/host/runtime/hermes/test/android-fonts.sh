#!/bin/sh
# android-fonts.sh: android-fonts.js as an app of `hylo build`, compared with the WebView of the
# same phone. ANDROID_SERIAL names it, and HYLO_KITS can name other kits. Its WebView needs the
# test browser that emulators have.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
to="$root/.reports/android-fonts"
app=dev.hylo.hermes.test.fonts
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
mkdir -p "$to/page"
rm -rf "$to/app"
cp "$here/android-fonts.html" "$to/page/index.html"
cp "$here/android-fonts.js" "$to/page/main.js"
node "$root/packages/bundler/src/cli.ts" build "$to/page" --target android --dev --app-id $app --out "$to/app" >"$to/build.txt"
"$adb" install "$to/app"/*.apk >/dev/null
"$adb" shell settings put secure immersive_mode_confirmations confirmed
"$adb" logcat -c
"$adb" shell am start -S -n $app.dev/dev.hylo.app.HyloActivity >/dev/null
waited=0
until "$adb" logcat -d -s hylo | grep -q "fonts ready"; do
  sleep 1
  waited=$((waited + 1))
  [ $waited -lt 60 ] || break
done
"$adb" exec-out screencap -p >"$to/app.png"
"$adb" logcat -d -s hylo >"$to/app.txt"
"$adb" shell am force-stop $app.dev

python3 -m http.server 8487 --bind 127.0.0.1 --directory "$to/page" >/dev/null 2>&1 &
server=$!
trap 'kill $server' EXIT
"$adb" reverse tcp:8487 tcp:8487 >/dev/null
"$adb" shell am start -n org.chromium.webview_shell/.WebViewBrowserActivity -a android.intent.action.VIEW -d "http://localhost:8487/?$$" >/dev/null
sleep 15
"$adb" exec-out screencap -p >"$to/webview.png"
socket=$("$adb" shell cat /proc/net/unix | grep -o "webview_devtools_remote_[0-9]*" | head -1)
"$adb" forward tcp:9333 "localabstract:$socket" >/dev/null
curl -s http://127.0.0.1:9333/json >"$to/webview.json"
"$adb" forward --remove tcp:9333
"$adb" shell am force-stop org.chromium.webview_shell
node -e '
  const { readFileSync } = require("node:fs");
  const [app, title] = process.argv.slice(1).map((file) => readFileSync(file, "utf8"));
  const widths = Object.entries(JSON.parse(/WIDTHS (\{.*\})/.exec(app)[1]));
  const webview = JSON.parse(/WIDTHS (\[.*?\])/.exec(title)[1]);
  let bad = 0;
  if (webview.length !== widths.length) throw new Error("not the same cases");
  for (const [i, [name, ours]] of widths.entries()) {
    const width = webview[i];
    const good = Math.abs(ours - width) <= width / 100;
    if (!good) bad++;
    console.log(`${good ? "ok    " : "FAILED"} ${name}: ${ours} for ${width}`);
  }
  console.log(bad ? `FAILED: ${bad}` : "all widths are those of the WebView");
  process.exitCode = bad ? 1 : 0;
' "$to/app.txt" "$to/webview.json"
