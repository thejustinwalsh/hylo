#!/bin/sh
# C: Object3D.updateMatrixWorld of three.js, with and without generated types.
set -eu
. "$(dirname "$0")/../target.sh"
here="$hermes_folder/experiments/typed"
out="$root/.reports/experiments/typed"
packages="$root/.reports/slice"
mkdir -p "$out" "$packages"
target macos
[ -d "$packages/node_modules" ] || {
  echo '{"private":true}' > "$packages/package.json"
  npm install --prefix "$packages" --silent --cache "$TMPDIR/npm" three@0.184.0 typescript@5.9.3
}
node "$here/annotate.mjs" "$packages" "$out"
unit typed "$out/typed.js" "$out" -typed
unit libm "$out/typed-libm.js" "$out" -typed
unit plain "$out/plain.js" "$out"
"$h/host/hermesc" -w -O -Xes6-block-scoping -emit-binary -out "$out/plain.hbc" "$out/plain.js"
{ echo 'globalThis.print=console.log;'; cat "$out/plain.js"; } > "$out/node.cjs"
for name in typed libm plain; do
  # clang would join sin and cos into one call whose last bits differ.
  $cc $cflags -fno-strict-aliasing -fno-builtin -c "$out/$name.c" -o "$out/$name.o"
  runner "$out" "$name" "U($name)" "" "$out/$name.o"
done
runner "$out" bytecode "" ""
for run in 1 2 3; do
  echo "node:                       $(node "$out/node.cjs")"
  echo "node without a JIT:         $(node --jitless "$out/node.cjs")"
  echo "bytecode:                   $("$out/bytecode" "$out/plain.hbc")"
  echo "static, no types:           $("$out/plain")"
  echo "static, types:              $("$out/typed")"
  echo "static, types, C sin, cos:  $("$out/libm")"
done
