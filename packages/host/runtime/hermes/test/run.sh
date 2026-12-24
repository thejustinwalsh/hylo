#!/bin/sh
# run.sh macos: the tests of the web APIs, with Bun 1.5 as the reference.
# HYLO_BUN names that Bun.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
out="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$out/bun}
"$here/build.sh" "$1"
"$here/../vendor.sh" wpt
mkdir -p "$out/files"
printf 'A file.\n' >"$out/files/text.txt"
printf '{"a":[1,2,{"b":null}]}' >"$out/files/data.json"
printf '\000\001\377\012' >"$out/files/data.bin"
printf 'accent' >"$out/files/a né.txt"
"$bun" "$here/images.ts" "$out/files"
export HYLO_FILES="$out/files"
script() { # name: test/<name>.ts as one script
  "$bun" build "$here/$1.ts" --target=browser --format=esm --outfile="$out/$1.mjs" >/dev/null
  { printf 'globalThis.testFiles = "file://%s";\n(async () => {\n' "$out/files"
    cat "$out/$1.mjs"
    printf '})();\n'; } >"$out/$1.cjs"
}
script apis
"$bun" "$out/apis.cjs" >"$out/apis.bun.txt" 2>&1
"$out/$1/run" "$out/apis.cjs" >"$out/apis.hermes.txt" 2>&1
if diff "$out/apis.bun.txt" "$out/apis.hermes.txt"; then
  echo "apis: $(grep -c . "$out/apis.hermes.txt") lines, the same in Bun and Hermes"
else
  echo "apis: FAILED, Bun prints < and Hermes prints >"
fi
script decode
"$out/$1/run" "$out/decode.cjs"
# localStorage, in two runs.
state=$(mktemp -d "$out/state.XXXXXX")
for name in state state.bun; do
  case $name in *.bun) HYLO_FOR=bun ;; *) HYLO_FOR=hermes ;; esac
  export HYLO_FOR
  "$bun" "$here/../bundle.ts" "$here/state.ts" "$out/$name.part"
  { printf 'globalThis.testFolder = "%s/data/%s";\n' "$state" "$name"; cat "$out/$name.part"; } >"$out/$name.js"
done
for run in 1 2; do "$bun" "$out/state.bun.js"; done >"$out/state.bun.txt"
for run in 1 2; do "$out/$1/run" "$out/state.js"; done >"$out/state.hermes.txt"
diff "$out/state.bun.txt" "$out/state.hermes.txt" && echo "localStorage: the same in Bun and Hermes"
"$bun" "$here/wpt.ts" "$out/$1/run" >"$out/wpt.txt" 2>&1 || true
tail -1 "$out/wpt.txt"
