#!/bin/sh
# ios-touch.sh <video.mp4> [seconds]: plays the play app (HYLO_STAY=1 ios.sh play ...) with
# touches of a UI test, in the running simulator that HYLO_SIMULATOR names, and records the
# screen meanwhile. It fails without a match. HYLO_COMMANDS is a file with lines for
# ios/Touches.swift to do in place of the game, and
# HYLO_APP is the name of another app. Needs xcodegen.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
bun=${HYLO_BUN:-$root/.reports/hermes-apis/bun}
build="$root/.reports/ios-touch"
to="${HYLO_APPS:-$root/.reports/hermes-apis}/ios-sim"
mkdir -p "$build"
for file in Touches.swift Host.swift project.yml; do
  cmp -s "$here/ios/$file" "$build/$file" || { cp "$here/ios/$file" "$build/"; rm -f "$build/built"; }
done
if [ ! -f "$build/built" ]; then
  (cd "$build" && xcodegen generate -q --spec project.yml)
  xcodebuild build-for-testing -project "$build/Touches.xcodeproj" -scheme Touches -jobs 2 \
    -destination "id=$HYLO_SIMULATOR" -derivedDataPath "$build/dd" >"$build/build.log" 2>&1 ||
    { grep "error" "$build/build.log" | head; exit 1; }
  touch "$build/built"
fi
# Not in the worktree: a program in the simulator would ask for an external disk.
folder=$(mktemp -d /tmp/hylo-touch.XXXXXX)
touches="$folder/touches.txt"
: >"$touches"
TEST_RUNNER_HYLO_APP="dev.hylo.hermes.test.${HYLO_APP:-play}" TEST_RUNNER_HYLO_TOUCHES="$touches" \
  xcodebuild test-without-building -xctestrun "$(ls "$build"/dd/Build/Products/*.xctestrun | head -1)" \
  -destination "id=$HYLO_SIMULATOR" >"$build/test.log" 2>&1 &
test=$!
waited=0
until [ -f "$touches.ready" ]; do
  sleep 1
  waited=$((waited + 1))
  [ $waited -lt 90 ] || { echo "FAILED: the UI test did not start"; tail -5 "$build/test.log"; kill $test; exit 1; }
done
xcrun simctl io "$HYLO_SIMULATOR" recordVideo --codec h264 --force "$1" >/dev/null 2>&1 &
recording=$!
sleep 1
played=0
if [ -n "${HYLO_COMMANDS:-}" ]; then
  cat "$HYLO_COMMANDS" >>"$touches"
  sleep "${2:-25}"
else
  HYLO_TOUCHES="$touches" HYLO_OUTPUT="$to/play.txt" "$bun" "$here/play-touch.ts" "${2:-25}" || played=1
fi
echo end >>"$touches"
kill -INT $recording
wait $recording || true
wait $test || { echo "FAILED: the UI test"; grep "error" "$build/test.log" | head -5; played=1; }
rm -rf "$folder"
exit $played
