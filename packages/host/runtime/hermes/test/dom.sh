#!/bin/sh
# dom.sh macos: the cases of blitz-dom/dom-cases.mjs in Chrome, in Bun and in
# Hermes. HYLO_NATIVE_LIB has the DOM library for Bun. It also writes dom.js,
# the script for another target.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
chrome=$(cd "$root/packages/host/blitz-dom" && node dom-browser.mjs)
for name in dom dom.bun; do
  case $name in *.bun) export HYLO_FOR=bun ;; *) export HYLO_FOR=hermes ;; esac
  "$bun" "$here/../bundle.ts" "$here/dom.ts" "$out/$name.part"
  { printf 'globalThis.chromeResults = %s;\n' "$chrome"; cat "$out/$name.part"; } >"$out/$name.js"
done
"$bun" "$out/dom.bun.js" >"$out/dom.bun.txt"
HYLO_BYTECODE=1 "$here/app.sh" macos dom "$out/dom.js"
"$out/macos/dom" "$out/macos/dom.hbc" >"$out/dom.macos.txt"
grep Chrome "$out/dom.macos.txt"
diff "$out/dom.bun.txt" "$out/dom.macos.txt" && echo "The same in Bun and Hermes"
