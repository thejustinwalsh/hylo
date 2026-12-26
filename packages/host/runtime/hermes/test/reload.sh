#!/bin/sh
# reload.sh ios-sim|android: a page that calls location.reload() 25 times, at once or up to
# 1.5 s later, while its images download. The app must stay open, and no page may get an image
# of an earlier one. It builds the page with `hylo build`, so HYLO_KITS can name other kits.
# HYLO_SIMULATOR or ANDROID_SERIAL names the running phone, which needs the network.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
to="$root/.reports/reload"
app=dev.hylo.hermes.test.reload
log="$to/$1.txt"
rm -rf "$to/$1"
mkdir -p "$to/page"
cat >"$to/page/index.html" <<'END'
<!doctype html><meta charset="utf-8"><title>Reload</title>
<style>img, div { display: inline-block; width: 80px; height: 50px }</style>
<script type="module" src="./main.js"></script>
END
cat >"$to/page/main.js" <<'END'
const n = Number(sessionStorage.n ?? 0);
const folder = "https://cdn.jsdelivr.net/gh/mrdoob/three.js@r170/examples/textures/";
const files = ["planets/earth_atmos_2048.jpg", "planets/moon_1024.jpg", "uv_grid_opengl.jpg", "crate.gif"];
console.log(`page ${n}`);
let loaded = 0;
for (let i = 0; i < 20; i++) {
  // Another address on each page, so that none comes from a cache.
  const url = `${folder}${files[i % files.length]}?page=${n}-${i}`;
  const element = document.createElement(i % 2 ? "div" : "img");
  if (i % 2) element.style.background = `url(${url})`;
  else {
    element.onload = () => {
      loaded++;
      if (!element.src.includes(`?page=${n}-`)) console.log("an image of another page");
    };
    element.src = url;
  }
  document.body.append(element);
}
if (n === 24) setTimeout(() => console.log(`end, ${loaded} of 10 images`), 9000);
else
  setTimeout(() => {
    sessionStorage.n = String(n + 1);
    location.reload();
  }, [0, 20, 100, 250, 500, 900, 1500][n % 7]);
END
wait_for_end() {
  waited=0
  until "$@" | grep -q "end, "; do
    sleep 1
    waited=$((waited + 1))
    [ $waited -lt 60 ] || return 0
  done
}
case $1 in
ios-sim)
  node "$root/packages/bundler/src/cli.ts" build "$to/page" --target ios --app-id $app --out "$to/$1" >"$to/build.txt"
  xcrun simctl install "$HYLO_SIMULATOR" "$to/$1"/*.app
  : >"$log"
  xcrun simctl launch --console-pty --terminate-running-process "$HYLO_SIMULATOR" $app >"$log" 2>&1 &
  wait_for_end cat "$log"
  xcrun simctl terminate "$HYLO_SIMULATOR" $app 2>/dev/null || true
  ;;
android)
  adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
  # Android installs only signed apps, and the build signs a debug variant itself.
  node "$root/packages/bundler/src/cli.ts" build "$to/page" --target android --dev --app-id $app --out "$to/$1" >"$to/build.txt"
  "$adb" install "$to/$1"/*.apk >/dev/null
  "$adb" logcat -c
  "$adb" shell am start -S -n $app.dev/dev.hylo.app.HyloActivity >/dev/null
  wait_for_end "$adb" logcat -d -s hylo
  "$adb" logcat -d -s hylo >"$log"
  "$adb" shell am force-stop $app.dev
  ;;
esac
pages=$(grep -c "page [0-9]*.\{0,1\}$" "$log" || true)
echo "$1: $pages of 25 pages, $(grep -o "end, .*images" "$log" || echo "no end")"
[ "$pages" = 25 ] && grep -q "end, 10 of 10" "$log" && ! grep -q "an image of another page" "$log"
