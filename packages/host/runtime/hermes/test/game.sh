#!/bin/sh
# game.sh <folder of a built Vite page>: makes the scripts that run the page
# in .reports/hermes-apis or HYLO_OUT. play.js runs it as an app on a phone, with touches, the
# safe area, and sound on a silent sink, or on the device with HYLO_SOUND=device,
# or on it without being heard with HYLO_SOUND=muted.
# The others have no audio. game.bun.js and
# game.js draw the same frames. game{.bun,}-window.js and game{.bun,}-offscreen.js
# use the real clock and measure it, and game{.bun,}-fixed.js measures the same 900 frames. Bake the page's canvases first with
# blitz-dom/bake.mjs.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
here="$root/packages/host/runtime/hermes"
bun=${HYLO_BUN:-$root/.reports/hermes-apis/bun}
out=${HYLO_OUT:-$root/.reports/hermes-apis}
wgpu=${HYLO_WGPU_BUN:?the folder of wgpu-bun 29.1.0}
page=$1
script=$(ls "$page"/assets/index-*.js)
files="game=$script wgpu-bun=$wgpu /audio/provider.ts=$here/test/no-audio.ts"
"$bun" "$here/test/game-setup.ts" "$page" >"$out/game-setup.js"
for name in game game.bun; do
  case $name in *.bun) export HYLO_FOR=bun ;; *) export HYLO_FOR=hermes ;; esac
  "$bun" "$here/bundle.ts" "$here/test/game.ts" "$out/$name.part" $files
  cat "$out/game-setup.js" "$out/$name.part" >"$out/$name.js"
  for live in window offscreen fixed; do
    { cat "$out/game-setup.js"
      printf 'globalThis.gameSetup.live = "%s";\n' "$live"
      cat "$out/$name.part"; } >"$out/$name-$live.js"
  done
done
native=$(cd "$root/node_modules/.bun/node_modules/node-web-audio-api" && pwd -P)
(export HYLO_FOR=phone
  "$bun" "$here/bundle.ts" "$here/test/play.ts" "$out/play.part" "game=$script" "wgpu-bun=$wgpu" \
    "node-web-audio-api=$native")
{ cat "$out/game-setup.js"
  printf 'globalThis.gameSetup.sound = "%s";\n' "${HYLO_SOUND:-}"
  cat "$out/play.part"; } >"$out/play.js"
