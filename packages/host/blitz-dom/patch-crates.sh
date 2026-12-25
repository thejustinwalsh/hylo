#!/usr/bin/env bash
# Unpack the pinned Blitz crates into vendor/ and apply our patches.
# Cargo.toml builds those copies.
#   blitz-paint.patch  effects look as they do in a browser
#   blitz-dom.patch    inline SVG gets the colors and strokes of the page's CSS,
#                      text fields show a placeholder and their text as Chrome does
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
version=0.3.0-beta.8
sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1
}
patch_crate() {
  local name="$1" checksum="$2" archive="$1-$version.crate" stamp
  stamp="$checksum $(tr -d '\r' < "$here/$name.patch" | git hash-object --stdin)"
  if [[ "$(cat "$name.stamp" 2>/dev/null)" == "$stamp" ]]; then return; fi
  rm -rf "$name" "$name-$version" "$name.stamp"
  curl --fail --silent --show-error --location --retry 3 --output "$archive" \
    "https://static.crates.io/crates/$name/$archive"
  if [[ "$(sha256 "$archive")" != "$checksum" ]]; then
    echo "$archive does not have the pinned SHA-256 $checksum." >&2
    exit 1
  fi
  tar -xzf "$archive"
  mv "$name-$version" "$name"
  rm "$archive"
  tr -d '\r' < "$here/$name.patch" | patch --batch --forward -d "$name" -p1
  echo "$stamp" > "$name.stamp"
}
mkdir -p "$here/vendor"
cd "$here/vendor"
patch_crate blitz-paint e8f55c1c1f8e4cfcfa58e70d41a1ea25ac2e99134d49da1bb6c03147fed88298
patch_crate blitz-dom a719aaa395e5aeaee64bab0203490092c027ae0e9e5f174dfde85743340383d0
