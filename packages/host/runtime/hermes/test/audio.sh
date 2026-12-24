#!/bin/sh
# audio.sh <match-3d>: runs audio.ts in Bun with node-web-audio-api and in Hermes
# with the preset, and compares lines and samples. Nothing plays.
# HYLO_WGPU_BUN is the folder of wgpu-bun. With HYLO_AUDIO_LOG it compares that
# output, as of a phone, in place of a run on this Mac.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
native=$(cd "$root/node_modules/.bun/node_modules/node-web-audio-api" && pwd -P)
game="game-sounds=$1/src/audio/sfx.js"
HYLO_FOR=bun "$bun" "$here/../bundle.ts" "$here/audio.ts" "$out/audio.bun.js" "$game" \
  "node-web-audio-api=$here/bun-audio.ts"
HYLO_NODE_AUDIO="$native/index.js" "$bun" "$out/audio.bun.js" >"$out/audio.bun.txt" 2>&1
log=${HYLO_AUDIO_LOG:-}
if [ -z "$log" ]; then
  log="$out/audio.macos.txt"
  "$bun" "$here/../bundle.ts" "$here/audio.ts" "$out/audio.js" "$game" "node-web-audio-api=$native"
  HYLO_BYTECODE=1 "$here/app.sh" macos audio "$out/audio.js"
  "$out/macos/audio" "$out/macos/audio.hbc" >"$log" 2>&1
fi
grep TIME "$log"
"$bun" "$here/compare-audio.ts" "$out/audio.bun.txt" "$log"
grep -v "DATA\|TIME" "$out/audio.bun.txt" >"$out/audio.bun.lines"
grep -v "DATA\|TIME" "$log" >"$out/audio.lines"
if diff "$out/audio.bun.lines" "$out/audio.lines"; then
  echo "audio: $(grep -c . "$out/audio.lines") lines, the same in Bun and Hermes"
else
  echo "audio: FAILED, Bun prints < and Hermes prints >"
  exit 1
fi
