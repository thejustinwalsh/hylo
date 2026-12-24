#!/usr/bin/env bash
# Unpack the pinned blitz-paint crate into vendor/ and apply blitz-paint.patch.
# Cargo.toml builds that copy. The patch makes effects look as they do in a browser.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name=blitz-paint-0.3.0-beta.8
checksum=e8f55c1c1f8e4cfcfa58e70d41a1ea25ac2e99134d49da1bb6c03147fed88298
sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1
}
stamp="$checksum $(tr -d '\r' < "$here/blitz-paint.patch" | git hash-object --stdin)"
if [[ "$(cat "$here/vendor/stamp" 2>/dev/null)" == "$stamp" ]]; then exit 0; fi
rm -rf "$here/vendor"
mkdir -p "$here/vendor"
cd "$here/vendor"
curl --fail --silent --show-error --location --retry 3 --output "$name.crate" \
  "https://static.crates.io/crates/blitz-paint/$name.crate"
if [[ "$(sha256 "$name.crate")" != "$checksum" ]]; then
  echo "$name.crate does not have the pinned SHA-256 $checksum." >&2
  exit 1
fi
tar -xzf "$name.crate"
mv "$name" blitz-paint
rm "$name.crate"
tr -d '\r' < "$here/blitz-paint.patch" | patch --batch --forward -d blitz-paint -p1
echo "$stamp" > stamp
