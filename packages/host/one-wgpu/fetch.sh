#!/usr/bin/env bash
# Get the pinned sources of wgpu and wgpu-native into vendor/ and apply our patches.
#   wgpu.patch         wgpu can wrap a device and a texture that wgpu-native made
#   wgpu-native.patch  builds with wgpu 30.0.2 from crates.io, keeps the C function
#                      wgpuDevicePoll of version 29, and gives Rust code its ids
#
# wgpu-native has no release for wgpu 30. The commit below is the head of
# https://github.com/gfx-rs/wgpu-native/pull/630, which is not merged. That port is the
# work of Inner-Daemons and Matt Hargett (matthargett), under MIT or Apache-2.0.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../blitz-dom/patch-crates.sh"

wgpu_version=30.0.2
wgpu_sha256=146fc3d654250e6207921a66c87534c621bc886c70df83dcf466c1d66813810e
native_commit=8322fe1a94ad0193c3393d03fd2a2f3c565e320b
headers_commit=673658bc2bd70ec39fc55ebe6bb0173cf6d0a603

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1
}
patch_id() { tr -d '\r' < "$here/$1.patch" | git hash-object --stdin; }
apply() { tr -d '\r' < "$here/$1.patch" | patch --batch --forward -d "$1" -p1; }
# checkout <repository> <commit> <folder>: a commit id is a hash of all its files.
checkout() {
  git init --quiet "$3"
  git -C "$3" -c core.autocrlf=false fetch --quiet --depth 1 "https://github.com/$1" "$2"
  git -C "$3" -c core.autocrlf=false checkout --quiet --detach "$2"
  test "$(git -C "$3" rev-parse HEAD)" = "$2"
  rm -rf "$3/.git"
}
mkdir -p "$here/vendor"
cd "$here/vendor"

stamp="$wgpu_sha256 $(patch_id wgpu)"
if [[ "$(cat wgpu.stamp 2>/dev/null)" != "$stamp" ]]; then
  archive="wgpu-$wgpu_version.crate"
  rm -rf wgpu "wgpu-$wgpu_version" wgpu.stamp
  curl --fail --silent --show-error --location --retry 3 --output "$archive" \
    "https://static.crates.io/crates/wgpu/$archive"
  if [[ "$(sha256 "$archive")" != "$wgpu_sha256" ]]; then
    echo "$archive does not have the pinned SHA-256 $wgpu_sha256." >&2
    exit 1
  fi
  tar -xzf "$archive"
  mv "wgpu-$wgpu_version" wgpu
  rm "$archive"
  apply wgpu
  echo "$stamp" > wgpu.stamp
fi

stamp="$native_commit $headers_commit $(patch_id wgpu-native)"
if [[ "$(cat wgpu-native.stamp 2>/dev/null)" != "$stamp" ]]; then
  rm -rf wgpu-native wgpu-native.stamp
  checkout gfx-rs/wgpu-native "$native_commit" wgpu-native
  rm -rf wgpu-native/ffi/webgpu-headers
  checkout webgpu-native/webgpu-headers "$headers_commit" wgpu-native/ffi/webgpu-headers
  apply wgpu-native
  echo "$stamp" > wgpu-native.stamp
fi
