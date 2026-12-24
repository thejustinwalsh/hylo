#!/bin/sh
# run.sh <match-3d> [ios-sim|android]: renders the game's sounds with
# node-web-audio-api in Bun, and with the same Rust crate behind C functions in
# Hermes, and compares the samples. Nothing plays. HYLO_WGPU_BUN is the folder of
# wgpu-bun. With a second target it only builds the library for that target.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../../.." && pwd)
hermes="$root/packages/host/runtime/hermes"
out="$root/.reports/hermes-apis"
. "$hermes/test/target.sh"
bun=${HYLO_BUN:-$out/bun}
export CARGO_TARGET_DIR="$root/.reports/audio"
build() { # rustc target or ""
  (cd "$here" && cargo build --release -j3 ${1:+--target "$1"})
}
case "${2:-}" in
  ios-sim) target ios-sim; build aarch64-apple-ios-sim; exit ;;
  android)
    target android
    export CC_aarch64_linux_android="$ndk/aarch64-linux-android26-clang"
    export CXX_aarch64_linux_android="$ndk/aarch64-linux-android26-clang++"
    export AR_aarch64_linux_android="$ndk/llvm-ar"
    export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$ndk/aarch64-linux-android26-clang"
    build aarch64-linux-android
    exit ;;
esac
target macos
build ""
library="$CARGO_TARGET_DIR/release/libhylo_audio_proof.dylib"
install_name_tool -id "$library" "$library" 2>/dev/null
codesign -f -s - "$library" 2>/dev/null
native=$(cd "$root/node_modules/.bun/node_modules/node-web-audio-api" && pwd -P)
HYLO_FOR=bun "$bun" "$hermes/bundle.ts" "$here/sounds.ts" "$out/sounds.bun.js" \
  "game-sounds=$1/src/audio/sfx.js" "audio-context=$here/bun-context.ts"
"$bun" "$hermes/bundle.ts" "$here/sounds.ts" "$out/sounds.js" \
  "game-sounds=$1/src/audio/sfx.js" "audio-context=$here/context.ts"
HYLO_TEST_LINK="$library" HYLO_TEST_TABLES="$here/symbols.ts" HYLO_BYTECODE=1 \
  "$hermes/test/app.sh" macos sounds "$out/sounds.js"
HYLO_NODE_AUDIO="$native/index.js" "$bun" "$out/sounds.bun.js" >"$out/sounds.bun.txt"
"$out/macos/sounds" "$out/macos/sounds.hbc" >"$out/sounds.macos.txt"
grep TIME "$out/sounds.macos.txt"
"$bun" "$here/compare.ts" "$out/sounds.bun.txt" "$out/sounds.macos.txt"
