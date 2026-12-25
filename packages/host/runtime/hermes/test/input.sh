#!/bin/sh
# input.sh: the cases of blitz-dom/input-cases.mjs in Hermes on macOS, compared with
# Chrome. It runs blitz-dom/input-support.ts, which is written for Bun, with a small
# stand-in for Bun. dom-library.sh macos builds the DOM library.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
chrome=$(cd "$root/packages/host/blitz-dom" && node input-browser.mjs)
HYLO_FOR=hermes "$bun" "$here/../bundle.ts" "$root/packages/host/blitz-dom/input-support.ts" "$out/input.part" \
  "/page-files.ts=$here/input-files.ts"
# It goes in after the runtime's own Bun object, which has only `inspect`.
chrome="$chrome" awk '
  /^\/\/ .*blitz-dom\/input-support\.ts$/ {
    print "Object.assign(globalThis.Bun, { argv: [], sleep: (time) => new Promise((done) => setTimeout(done, time)), spawnSync: () => ({ stdout: JSON.stringify(" ENVIRON["chrome"] ") }) });"
    print "process.exit = () => console.log(\"input done\");"
  }
  /^rmSync\(folder/ { next }
  { print }' "$out/input.part" >"$out/input.js"
HYLO_BYTECODE=1 "$here/app.sh" macos input "$out/input.js"
"$out/macos/input" "$out/macos/input.hbc"
