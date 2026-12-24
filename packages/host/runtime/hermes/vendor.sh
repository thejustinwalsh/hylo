#!/bin/sh
# Fetches the pinned third-party sources of this folder into .reports/hermes-apis.
#   vendor.sh        Ada, stb_image and event-target-shim. The app has them.
#   vendor.sh wpt    also the Web Platform Tests of test/wpt.txt
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
out="$root/.reports/hermes-apis"
mkdir -p "$out/downloads" "$out/vendor"

fetch() { # URL, file, sha256
  [ -f "$out/downloads/$2" ] || {
    curl -fsSL -o "$out/downloads/$2.part" "$1"
    mv "$out/downloads/$2.part" "$out/downloads/$2"
  }
  echo "$3  $out/downloads/$2" | shasum -a 256 -c - >/dev/null
}
fetch https://github.com/ada-url/ada/releases/download/v4.1.1/singleheader.zip ada-4.1.1.zip \
  d87de673260243306f2a20d3a761de7cca8119b9491ac6b4ccdb3c88d731ef5c
fetch https://raw.githubusercontent.com/nothings/stb/1da9ade1e66195252114f5da497f244704a6c58d/stb_image.h stb_image.h \
  dfc2aadda6295f67f677587773f25e5bf8c8ad427ed0db7c518525c91e72e020
fetch https://registry.npmjs.org/event-target-shim/-/event-target-shim-6.0.2.tgz event-target-shim-6.0.2.tgz \
  ce129b4d75a332076f2e35da41be82ae934bb5188aba6bbe322299702fe3aeae
unzip -qo "$out/downloads/ada-4.1.1.zip" ada.cpp ada.h -d "$out/vendor"
cp "$out/downloads/stb_image.h" "$out/vendor/"
tar -xzf "$out/downloads/event-target-shim-6.0.2.tgz" -C "$out/vendor" --strip-components 1 \
  package/index.mjs package/index.d.ts
mv "$out/vendor/index.mjs" "$out/vendor/event-target-shim.mjs"
mv "$out/vendor/index.d.ts" "$out/vendor/event-target-shim.d.ts"

[ "${1:-}" = wpt ] || exit 0
commit=9d0d0984abf180c02278efbafcf68a5be0b24a98
wpt="$out/wpt"
{ grep -v '^#' "$here/test/wpt.txt" && printf '%s\n' resources/testharness.js LICENSE.md; } | while read -r file; do
  [ -f "$wpt/$file" ] && continue
  mkdir -p "$wpt/$(dirname "$file")"
  curl -fsSL -o "$wpt/$file" "https://raw.githubusercontent.com/web-platform-tests/wpt/$commit/$file"
done
