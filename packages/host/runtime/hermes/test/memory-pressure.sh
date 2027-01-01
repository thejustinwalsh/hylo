#!/bin/sh
# macOS needs SDL3 via pkg-config and the Android kit's webgpu.h.
# With --android, also test the open "play" APK from android.sh on a test device.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
scratch=$(mktemp -d)
trap 'rm -f "$scratch/check"; rmdir "$scratch"' EXIT
clang -std=c11 -O2 -Wl,-dead_strip -I"$root/.reports/gpu/android/include/webgpu" \
  $(pkg-config --cflags sdl3) "$here/memory-pressure.c" $(pkg-config --libs sdl3) -o "$scratch/check"
"$scratch/check"

[ "${1:-}" = --android ] || exit 0
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
app=dev.hylo.hermes.test
events() { "$adb" exec-out "run-as $app cat files/output.txt" | awk '/^event: memorypressure visible/ { n++ } END { print n + 0 }'; }
"$adb" shell dumpsys window | grep 'mCurrentFocus=' | grep -q "$app/"
before=$(events)
"$adb" shell am send-trim-memory "$app" RUNNING_LOW
attempt=0
while [ "$attempt" -lt 30 ]; do
  sleep .1
  if [ "$(events)" -gt "$before" ]; then
    echo "Android trim reached the visible page"
    exit 0
  fi
  attempt=$((attempt + 1))
done
echo "No memorypressure event reached the play page" >&2
exit 1
