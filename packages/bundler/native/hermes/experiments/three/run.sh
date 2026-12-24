#!/bin/sh
# C: compiles the page of examples/match-3d, and runs a scene graph of the same
# three.js in Static Hermes, Hermes bytecode and Node.
#   run.sh [--game]   --game also compiles the whole game's C, which takes minutes.
set -eu
. "$(dirname "$0")/../target.sh"
here="$hermes_folder/experiments/three"
out="$root/.reports/experiments/three"
game="$root/.reports/match-3d"
mkdir -p "$out" "$game"
target macos

cp -R "$root/examples/match-3d/." "$game/"
[ -d "$game/node_modules" ] || npm ci --prefix "$game" --silent --cache "$TMPDIR/npm"
(cd "$game" && ./node_modules/.bin/vite build --logLevel error)
size() { stat -f %z "$1"; }

# Hermes has no top-level await, so the page's code goes into an async function.
{
  echo '(async()=>{"use strict";'
  grep -v '^//# sourceMappingURL' "$game"/dist/assets/index-*.js
  echo '})().catch(e=>print("page error",e&&e.message||e));'
} > "$out/game.js"
unit game "$out/game.js" "$out"
"$h/host/hermesc" -w -O -Xes6-block-scoping -emit-binary -out "$out/game.hbc" "$out/game.js"
echo "game: JavaScript $(size "$out/game.js"), bytecode $(size "$out/game.hbc"), C $(size "$out/game.c") bytes"
if [ "${1:-}" = --game ]; then
  /usr/bin/time $cc $cflags -Os -fno-strict-aliasing -c "$out/game.c" -o "$out/game.o"
  runner "$out" game "U(game)" "" "$out/game.o"
  runner "$out" empty "" ""
  $strip "$out/game" "$out/empty"
  echo "game: executable $(size "$out/game"), the runtime alone $(size "$out/empty") bytes"
  "$out/game" || true
fi

cp "$here/scene.js" "$here/intrinsics.js" "$game/"
"$game/node_modules/.bin/esbuild" "$game/scene.js" --bundle --minify --format=iife \
  --target=es2022 --log-level=error "--outfile=$out/scene.js"
{ echo 'globalThis.print=console.log;'; cat "$out/scene.js"; } > "$out/node.cjs"
unit scene "$out/scene.js" "$out"
"$h/host/hermesc" -w -O -Xes6-block-scoping -emit-binary -out "$out/scene.hbc" "$out/scene.js"
[ "$out/scene.o" -nt "$out/scene.js" ] ||
  $cc $cflags -fno-strict-aliasing -c "$out/scene.c" -o "$out/scene.o"
$cxx $cflags -std=c++17 -fno-rtti -ffp-contract=off -c "$here/intrinsics.cpp" -o "$out/intrinsics.o"
runner "$out" static "U(scene)" "" "$out/scene.o"
runner "$out" static-intrinsics "U(scene)" three_install "$out/scene.o" "$out/intrinsics.o"
runner "$out" bytecode "" ""
echo "scene: JavaScript $(size "$out/scene.js"), bytecode $(size "$out/scene.hbc") bytes"
for run in 1 2 3; do
  echo "node:               $(node "$out/node.cjs")"
  echo "node without a JIT: $(node --jitless "$out/node.cjs")"
  echo "bytecode:           $("$out/bytecode" "$out/scene.hbc")"
  echo "static:             $("$out/static")"
  echo "static, C++ matrix: $("$out/static-intrinsics")"
done
