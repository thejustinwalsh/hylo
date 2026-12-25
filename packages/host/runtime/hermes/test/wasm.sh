#!/bin/sh
# wasm.sh macos|android|ios-sim <three.js folder>: WebAssembly in Hermes and in Bun.
# wasm-api.ts has one of each thing between JavaScript and a module. wasm.ts runs three.js's
# Draco and Basis decoders and the Rapier physics engine. The results must be the same.
# HYLO_SIMULATOR is the running simulator of ios-sim. For Android it only builds the program and its files. HYLO_WASM_LOG compares the output of
# a phone in place of a run on this Mac, as api=<file> or libraries=<file>.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
system=$1
three=$(cd "$2" && pwd)
out="$root/.reports/wasm"
files="$out/files"
apis="$root/.reports/hermes-apis"
bun=${HYLO_BUN:-$apis/bun}
mkdir -p "$files" "$out/rapier"
"$here/../wasm/tools.sh"
fetch() { # file, address, sha256
  [ -f "$1" ] || curl -fsSL -o "$1" "$2"
  echo "$3  $1" | shasum -a 256 -c - >/dev/null
}
# Test images of three.js, and Rapier (Apache-2.0).
textures=https://raw.githubusercontent.com/mrdoob/three.js/r180/examples/textures/ktx2
fetch "$files/2d_etc1s.ktx2" $textures/2d_etc1s.ktx2 e56ddcc757fc73ff06bb0dac2a3533ce79c1e196ad895a3ff7dcc4d9de6b9d5d
fetch "$files/2d_uastc.ktx2" $textures/2d_uastc.ktx2 21b6912cae1f074ae3eda1b751f43c36eafc7eb83f3af71f85bba2ccbafce125
fetch "$out/rapier.tgz" https://registry.npmjs.org/@dimforge/rapier3d-compat/-/rapier3d-compat-0.21.0.tgz \
  e036e2e958b8d314b5731cbae256d3c4e42198cda8a56bf3b25fce983ded05b4
[ -f "$out/rapier/package.json" ] || tar -xzf "$out/rapier.tgz" -C "$out/rapier" --strip-components=1
[ -f "$files/mesh.drc" ] || "$bun" "$here/wasm-files.ts" "$three" "$files"
cp "$three/examples/jsm/libs/draco/draco_decoder.wasm" "$three/examples/jsm/libs/basis/basis_transcoder.wasm" "$files/"
for name in all shared throws simd loop; do
  "$root/.reports/wabt/wabt/bin/wat2wasm" --enable-exceptions "$here/wasm/$name.wat" -o "$files/$name.wasm"
done
rapier="$out/rapier/dist/rapier.mjs"
failed=0
run() { # name, script, where its modules are
  name=$1 script=$2
  shift 2
  for each in bun hermes; do
    HYLO_FOR=$each "$bun" "$here/../bundle.ts" "$here/$script" "$out/$name.$each.part" \
      "three=$three" "@dimforge/rapier3d-compat=$rapier" >/dev/null
    folder="'file://$files'"
    case $each-$system in
      hermes-android) folder="'file:///android_asset'" ;;
      hermes-ios-sim) folder="'file://' + hyloHermes.files()" ;;
    esac
    { echo "globalThis.testFiles = $folder;"; cat "$out/$name.$each.part"; } >"$out/$name.$each.js"
  done
  HYLO_WASM=$("$bun" "$here/../wasm-find.ts" "$out/found" "$@" 2>/dev/null)
  export HYLO_WASM
  log=
  case "${HYLO_WASM_LOG:-}" in "$name"=*) log=${HYLO_WASM_LOG#*=} ;; esac
  if [ -z "$log" ]; then
    "$here/app.sh" "$system" "wasm-$name" "$out/$name.hermes.js"
    log="$out/$name.hermes.txt"
    case $system in
      macos) HYLO_FILES="$files" "${HYLO_APPS:-$apis}/macos/wasm-$name" >"$log" 2>&1 ;;
      ios-sim)
        # An app prints nothing at its end, so the last line of Bun's output says it.
        "$bun" "$out/$name.bun.js" >"$out/$name.bun.txt" 2>&1
        last=$(tail -1 "$out/$name.bun.txt" | sed 's/ [0-9.]* [mn]s.*//; s/[][().*^$?+|{}\\]/./g')
        HYLO_FILES_FROM="$files" "$here/ios.sh" "wasm-$name" "^$last|Uncaught" >"$log" ;;
      *) return 0 ;;
    esac
  fi
  "$bun" "$out/$name.bun.js" >"$out/$name.bun.txt" 2>&1
  for each in "$out/$name.bun.txt" "$log"; do grep -v " [mn]s\|^GC " "$each" >"$each.lines"; done
  if diff "$out/$name.bun.txt.lines" "$log.lines"; then
    echo "$name: $(grep -c . "$log.lines") lines, the same in Bun and Hermes"
  else
    echo "$name: FAILED, Bun prints < and Hermes prints >"
    failed=1
  fi
  grep " [mn]s" "$log" || true
}
run api wasm-api.ts "$files/all.wasm" "$files/shared.wasm" "$files/throws.wasm" "$files/simd.wasm"
run libraries wasm.ts "$files/loop.wasm" "$files/draco_decoder.wasm" "$files/basis_transcoder.wasm" "$rapier"
exit $failed
