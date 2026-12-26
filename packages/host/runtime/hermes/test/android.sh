#!/bin/sh
# android.sh <emulator name>: builds the tests as Android apps, and runs them on
# that emulator, read-only and without a window. HYLO_GPU=host draws on the Mac's GPU. run.sh, gpu.sh,
# dom.sh and game.sh on macOS make what it compares with. HYLO_WGPU_BUN and
# HYLO_THREE are the packages' folders, and HYLO_PLAYWRIGHT the node_modules that
# has playwright-core. HYLO_GAME is the folder of match-3d.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
export TMPDIR="$root/.reports/tmp"
app() { # name, script, [folder of files]
  HYLO_BYTECODE=1 "$here/app.sh" android "$1" "$2"
  "$here/apk.sh" "$1" ${3:+"$3"}
}
"$here/dom-library.sh" android
"$here/audio-library.sh" android
for name in apis decode state pointers; do
  "$bun" "$here/../bundle.ts" "$here/$name.ts" "$out/$name-android.js"
done
for name in apis decode; do
  { echo 'globalThis.testFiles = "file:///android_asset";'
    cat "$out/$name-android.js"; } >"$out/android-$name.js"
  app "$name-android" "$out/android-$name.js" "$out/files"
done
{ echo 'globalThis.testTags = true;'; cat "$out/pointers-android.js"; } >"$out/android-tags.js"
{ echo 'globalThis.testWindow = true;'; cat "$out/cube.js"; } >"$out/cube-window.js"
app state-android "$out/state-android.js"
app ffi "$out/ffi.js"
app cube-window "$out/cube-window.js"
for target in bun phone; do
  HYLO_FOR=$target "$bun" "$here/../bundle.ts" "$here/seams.ts" "$out/seams.$target.js" \
    "wgpu-bun=$HYLO_WGPU_BUN" "three=$HYLO_THREE"
done
"$bun" "$out/seams.bun.js" >"$out/seams.bun.txt"
app seams "$out/seams.phone.js"
app dom "$out/dom.js"
app game "$out/game.js"
app game-window "$out/game-window.js"
app play "$out/play.js"
app audio "$out/audio.js"
HYLO_FOR=phone "$bun" "$here/../bundle.ts" "$here/touch.ts" "$out/touch.js" \
  "wgpu-bun=$HYLO_WGPU_BUN" "/audio/provider.ts=$here/no-audio.ts"
app touch "$out/touch.js"
export HYLO_TEST_C="$here/tagged.cpp"
app pointers-android "$out/pointers-android.js"
(export HYLO_TAGS=1; app tags-android "$out/android-tags.js")
unset HYLO_TEST_C

. "$root/packages/bundler/native/hermes/experiments/emulator.sh"
emulator "$1"
export ANDROID_SERIAL="emulator-$port"
run() { "$here/apk-run.sh" "$@"; }
# The app stays open: stay <when to take the picture> <name> <text to wait for> <picture>. Not
# HYLO_STAY=1 run ..., as sh keeps a variable that is set for a function.
stay() (
  export HYLO_STAY=1 HYLO_SHOT="$1"
  shift
  run "$@"
)
same() { # what, expected, got
  if diff "$2" "$3"; then echo "$1: the same as on macOS"; else echo "$1: FAILED"; fi
}
run apis-android "^TESTS|Uncaught" >"$out/apis.android.txt"
same "web APIs" "$out/apis.bun.txt" "$out/apis.android.txt"
run decode-android "all passed|FAILED$|Uncaught"
{ run state-android "state done|Uncaught"
  (export HYLO_KEEP=1; run state-android "state done|Uncaught"); } >"$out/state.android.txt"
same localStorage "$out/state.bun.txt" "$out/state.android.txt"
run pointers-android "pointers done|FAILED$|Uncaught"
run tags-android "pointers done|FAILED$|Uncaught"
run ffi "ffi done|FAILED$|Uncaught"
run dom "dom done|Uncaught" >"$out/dom.android.txt"
# A phone has a finger and no mouse, and fonts with other heights of a line.
printf '%s\n' "IntersectionObserver" "a rect of a scrolled element and in it" \
  "inline boxes in high and low lines" "media queries" >"$out/dom.other.txt"
grep -v "^  \|DOM cases are\|^dom done" "$out/dom.android.txt" | sort >"$out/dom.differ.txt"
if diff "$out/dom.other.txt" "$out/dom.differ.txt"; then echo "DOM cases: as in Chrome on a phone"; else echo "DOM cases: FAILED"; fi
run cube-window "cube done|FAILED|Uncaught" "$out/cube.android.png" >"$out/cube.android.txt"
grep -v PIXELS "$out/cube.android.txt"
"$bun" "$here/compare.ts" "$out/cube.bun.txt" "$out/cube.android.txt"
run seams "seams done|FAILED|Uncaught" >"$out/seams.android.txt"
"$bun" "$here/compare.ts" "$out/seams.bun.txt" "$out/seams.android.txt"
export HYLO_WAIT=90
run game-window "game done|FAILED|Uncaught" | grep '"target"\|FAILED\|Uncaught'
run audio "audio done|FAILED|Uncaught" >"$out/audio.android.txt"
HYLO_AUDIO_LOG="$out/audio.android.txt" "$here/audio.sh" "$HYLO_GAME"
# The game as an app that a person plays, and the page of touch-page.ts.
shown="STATE .*left\":\[|FAILED|Uncaught"
stay "$shown" play - "$out/play.android.png"
"$here/record.sh" "$out/play.android.mp4" 28
"$here/bars.sh"
"$here/background.sh" 10
$adb root >/dev/null
$adb wait-for-device
stay "" touch "touch ready|FAILED" "$out/touch.android.png"
"$bun" "$here/touch-run.ts"
# The same beside a cutout: the page is clear of it, or gets its size with viewport-fit=cover.
cutout=com.android.internal.display.cutout.emulation.tall
$adb shell cmd overlay enable $cutout
sleep 4
stay "" touch "touch ready|FAILED" "$out/touch-cutout.android.png"
"$bun" "$here/touch-run.ts"
stay "$shown" play - "$out/play-cutout.android.png"
"$here/record.sh" "$out/play-cutout.android.mp4" 28
$adb shell cmd overlay disable $cutout
# The Mac's size and pixel ratio. The emulator is read-only and forgets them.
$adb shell wm size 2560x1600
$adb shell wm density 320
HYLO_WAIT=900
run game "game done|FAILED|Uncaught" >"$out/game.android.txt"
grep "^frame\|^text\|FAILED\|Uncaught" "$out/game.android.txt"
"$bun" "$here/compare.ts" "$out/game.bun.txt" "$out/game.android.txt"
