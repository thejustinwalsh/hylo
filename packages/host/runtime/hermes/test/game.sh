#!/bin/sh
# game.sh <folder of a built Vite page>: makes the scripts that run the page
# without the HTML layer and audio, in .reports/hermes-apis. game.bun.js and
# game.js draw the same frames. game{.bun,}-window.js and game{.bun,}-offscreen.js
# use the real clock and measure it. Bake the page's canvases first with
# blitz-dom/bake.mjs. Bun also needs HYLO_IMAGE_LIB=.reports/hermes-apis/libimage.dylib.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
here="$root/packages/host/runtime/hermes"
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
wgpu=${HYLO_WGPU_BUN:?the folder of wgpu-bun 29.1.0}
page=$1
script=$(ls "$page"/assets/index-*.js)
files="game=$script wgpu-bun=$wgpu /dom.ts=$here/test/no-html.ts /audio/provider.ts=$here/test/no-audio.ts"
"$bun" "$here/test/game-setup.ts" "$page" >"$out/game-setup.js"
for name in game game.bun; do
  case $name in *.bun) export HYLO_FOR=bun ;; *) export HYLO_FOR=hermes ;; esac
  "$bun" "$here/bundle.ts" "$here/test/game.ts" "$out/$name.part" $files
  cat "$out/game-setup.js" "$out/$name.part" >"$out/$name.js"
  for live in window offscreen; do
    { cat "$out/game-setup.js"
      printf 'globalThis.gameSetup.live = "%s";\n' "$live"
      cat "$out/$name.part"; } >"$out/$name-$live.js"
  done
done
clang -O2 -w -dynamiclib -I"$out/vendor" "$here/image.c" -o "$out/libimage.dylib"
