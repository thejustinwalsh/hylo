#!/bin/sh
# Fetches the pinned Hermes for the experiments into .reports/hermes.
#   toolchain.sh [macos] [ios-sim] [ios] [android]
# The compilers and libraries are the public builds that deherm publishes
# (https://github.com/ts-defold/deherm, MIT). Hermes itself is MIT, from Meta.
set -eu
root=$(cd "$(dirname "$0")/../../../.." && pwd)
out="$root/.reports/hermes"
export TMPDIR="$root/.reports/tmp"
mkdir -p "$out" "$TMPDIR"

# deherm's upstream.lock names the same revision.
HERMES_REV=4947871513667919bf2fe225134af3e3a1a3772c
base=https://github.com/ts-defold/deherm/releases/download

fetch() { # name, release tag, asset, sha256 of the archive
  [ -f "$out/$1/.sha256" ] && [ "$(cat "$out/$1/.sha256")" = "$4" ] && return 0
  archive="$TMPDIR/$3"
  curl -fsSL -o "$archive" "$base/$2/$3"
  echo "$4  $archive" | shasum -a 256 -c - >/dev/null
  mkdir -p "$out/$1"
  tar -xzf "$archive" -C "$out/$1"
  rm "$archive"
  echo "$4" > "$out/$1/.sha256"
  echo "fetched $1"
}

case "$(uname -m)" in
  arm64) fetch host hermes-35d2ed2efe6c hermes-host-darwin-arm64.tar.gz \
    32464ae4b49f5037962d07134cc0e8cd4b81787eb6fd8a2fba9255f00c6871e8 ;;
  *) echo "The experiments run on an Apple silicon Mac." >&2; exit 1 ;;
esac

if [ "$(git -C "$out/source" rev-parse HEAD 2>/dev/null || true)" != "$HERMES_REV" ]; then
  git init -q "$out/source"
  git -C "$out/source" fetch -q --depth 1 https://github.com/facebook/hermes.git "$HERMES_REV"
  git -C "$out/source" checkout -q --detach "$HERMES_REV"
fi

# Only the headers that CMake writes; nothing is compiled here.
[ -f "$out/configured/external/llvh/include/llvh/Config/llvm-config.h" ] ||
  cmake -S "$out/source" -B "$out/configured" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DHERMES_ENABLE_TEST_SUITE=OFF -DHERMES_ENABLE_NAPI=OFF -DHERMES_ENABLE_INTL=OFF \
    > "$out/configure.log"

apple=libs-apple-dcf85f379935
for target in "$@"; do
  case "$target" in
    macos) fetch macos $apple hermes-arm64-osx.tar.gz \
      b9c5203b41fe256446a08376b5ed1abc3712fffe9c34658a5026d07fc56b7bba ;;
    ios-sim) fetch ios-sim $apple hermes-arm64_sim-ios.tar.gz \
      ad7524c4a082e5a7eb42f8ef67f282c285197f8985bfb57aa1ed9ca8dd27386b ;;
    ios) fetch ios $apple hermes-arm64-ios.tar.gz \
      62ac1d6945c5b35ef1c91190ff399e727f9bcaca050031fc8508a4e017921616 ;;
    android) fetch android libs-android-25166c45a4df hermes-arm64-android.tar.gz \
      44bbc3185c9053ad2e3f4d60204921bfc6ea9c58b2a5097c198c49a6f4725ed9 ;;
    *) echo "unknown target $target" >&2; exit 1 ;;
  esac
done
