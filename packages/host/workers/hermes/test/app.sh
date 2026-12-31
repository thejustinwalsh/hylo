#!/bin/bash
# app.sh <game> <name> [macos|ios-sim|android]: a game's page, with its workers, as a program
# without a window. build.sh says what it needs. Run it with HYLO_FILES=<out>/page/.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
out="$root/.reports/hermes-workers/$2"
rm -rf "$out/page"
mkdir -p "$out"
node "$here/../stage.ts" "$1" "$out" | sed -n '/^worker-/p' >"$out/workers"
{
  cat "$here/page.ts"
  # Imports go first, so each script is one that waits for the page above.
  grep -oE 'src="[^"]+\.js"' "$out/page/index.html" |
    sed -E 's|src="\.?/?(.*)"|await import("./page/\1");|'
} | sed "s|\"\.\./|\"$here/../|" >"$out/page-entry.ts"
workers=()
while read -r name; do [ -z "$name" ] || workers+=("$out/$name.ts"); done <"$out/workers"
target=${3:-macos}
HYLO_WASM=$(find "$out/page" -name "*.wasm") "$here/build.sh" "$target" "$2" "$out/page-entry.ts" ${workers[@]+"${workers[@]}"}
# workers.cpp looks up bytecode by name under HYLO_FILES, beside the page.
if [ "${WORKERS:-static}" = bytecode ]; then
  while read -r name; do
    [ -z "$name" ] || cp "$out/$target/$2-workers/$name" "$out/page/$name"
  done <"$out/workers"
fi
