#!/bin/sh
# Fetches wabt (Apache-2.0), whose wasm2c makes C of WebAssembly, and SIMDe (MIT), the
# headers for its vector instructions, into .reports/wabt.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
out="$root/.reports/wabt"
export TMPDIR="$root/.reports/tmp"
mkdir -p "$out" "$TMPDIR"
fetch() { # name, address, sha256, the parts of the archive that are needed
  [ "$(cat "$out/$1.sha256" 2>/dev/null || true)" != "$3" ] || return 0
  archive="$TMPDIR/$1.tar.gz"
  curl -fsSL -o "$archive" "$2"
  echo "$3  $archive" | shasum -a 256 -c - >/dev/null
  mkdir -p "$out/$1"
  name=$1 sum=$3
  shift 3
  tar -xzf "$archive" -C "$out/$name" --strip-components=1 "$@"
  rm "$archive"
  echo "$sum" >"$out/$name.sha256"
}
fetch wabt https://github.com/WebAssembly/wabt/releases/download/1.0.39/wabt-1.0.39-macos-arm64.tar.gz \
  168a83f22125a77d96ecb230341ed0e2b06b970aadb57eb89d2ed06f9b7f8aca wabt-1.0.39/bin
fetch simde https://github.com/simd-everywhere/simde/archive/refs/tags/v0.8.4.tar.gz \
  922bd25ef695f5e518418170c9b91f14255eee9216447d63bc2bb61d92d39cd0 simde-0.8.4/simde simde-0.8.4/COPYING
