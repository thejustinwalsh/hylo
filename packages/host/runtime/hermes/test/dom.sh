#!/bin/sh
# dom.sh macos: the cases of blitz-dom/dom-cases.mjs in Hermes, compared with Chrome.
# It runs blitz-dom/dom-support.ts, which is written for Bun, with a small stand-in for
# Bun. It also writes dom.js, the script for another target. dom-library.sh macos builds
# the DOM library.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
chrome=$(cd "$root/packages/host/blitz-dom" && node dom-browser.mjs)
HYLO_FOR=hermes "$bun" "$here/../bundle.ts" "$root/packages/host/blitz-dom/dom-support.ts" "$out/dom.part"
# It goes in after the runtime's own Bun object, which has only `inspect`.
chrome="$chrome" awk '
  /^\/\/ .*blitz-dom\/dom-support\.ts$/ {
    print "Object.assign(globalThis.Bun, { sleep: (time) => new Promise((done) => setTimeout(done, time)), spawnSync: () => ({ stdout: JSON.stringify(" ENVIRON["chrome"] ") }) });"
    print "process.exit = () => console.log(\"dom done\");"
  }
  { print }' "$out/dom.part" >"$out/dom.js"
HYLO_BYTECODE=1 "$here/app.sh" macos dom "$out/dom.js"
"$out/macos/dom" "$out/macos/dom.hbc" | tee "$out/dom.macos.txt"
