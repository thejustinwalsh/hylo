#!/usr/bin/env bash
# Unpack the pinned crates into vendor/ and apply our patches.
# Cargo.toml builds those copies.
#   blitz-paint.patch  effects look as they do in a browser
#                      on any screen: their lengths are CSS pixels
#                      and opacity, filters and clip paths also change shadows and outlines
#                      and a border can be cut out of an image
#                      and the layers of a background can blend with each other
#                      and letters can have an outline
#                      and image-set backgrounds and masks use the selected image
#                      and object-fit: none has the natural size of an image on any screen
#                      and buttons and text fields without styles look as in Chrome
#                      and inline elements have borders, round corners and shadows
#   blitz-dom.patch    inline SVG gets the colors and strokes of the page's CSS,
#                      text fields show a placeholder and their text as Chrome does
#                      a box that is gone since the last layout does not end the app
#                      container queries, and a file input with parts to style
#                      and text-wrap: balance
#                      and an image in content can stand in place of an element
#                      style elements count in their order in the page
#                      and a page without a font has sans-serif on Android
#                      and buttons and text fields have the font and the size of Chrome
#                      and inline elements have margins, borders and paddings
#                      and tables have captions, the column widths of browsers and shared borders
#   parley_engine.patch  Helvetica, Times and Courier have the line height of
#                      browsers on macOS, and Thai and its neighbors wrap by their words
#                      and there can be space beside a character
#   parley.patch       an emoji comes from the emoji font before that of `sans-serif`
#                      and `sub` and `sup` move as far as in browsers
#                      and on Linux and Android a line has the baseline of Chrome
#                      and the space beside a character is not selected
#   fontique.patch     on phones, a character that no font of the page or the script has
#                      comes from any font of the system that has it
#                      and Apple's systems read their font files in a fixed order
#                      and Android has the names of its own list, such as arial and monospace
#   glifo.patch        a damaged glyph of a font is empty, a color that it lacks is black,
#                      and a font without a head table is drawn
#   stylo.patch        a CSS animation starts after one that already runs in the same
#                      list, and a removed one leaves the look at once
#                      container queries and their units, and more media features
#                      and the outline of letters
#   stylo_taffy.patch  a button or a text field that is a block keeps its own width
#                      and a cell can have half of a line that it shares
#   vello_common.patch the texture of a blur leaves out what is outside of the page
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1
}
patch_crate() {
  local name="$1" version="$2" checksum="$3" archive="$1-$2.crate" stamp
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
patch_crate blitz-paint 0.3.0-beta.8 e8f55c1c1f8e4cfcfa58e70d41a1ea25ac2e99134d49da1bb6c03147fed88298
patch_crate blitz-dom 0.3.0-beta.8 a719aaa395e5aeaee64bab0203490092c027ae0e9e5f174dfde85743340383d0
patch_crate parley 0.14.0 61c998861be0826caf644770d2c2471af7c8167d39094dc863fa02e46de7ae73
patch_crate parley_engine 0.14.0 69dd62a75f25b47df7b5eebb57206a701b92b253b99500169b7aa9c7480d06b9
patch_crate fontique 0.14.0 ed8fc5fa81f4bf159a67873d2536575bc7b6e4cc21453aa232573372b19aac6b
patch_crate glifo 0.6.0 8f12d45bbb0eaf85805a439703c636124b4e70d7a5b5ca97affac0171189c603
patch_crate stylo 0.26.0 202a9a53d71ee689f532dc79e7ebc969a0f33c22718943166c4b552597ba5c78
patch_crate vello_common 0.5.0 174bb29766b3db7ed643b6355331752d1efc22c196f809120a963dd9d4ec0764
patch_crate stylo_taffy 0.3.0-beta.8 3a11104029f6e1182cfb942706e28f92a93c19e4883b90b38bf27ea6f8b28772
