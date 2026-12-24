#!/bin/sh
# libraries.sh ios-sim|macos: fetches SDL3 and wgpu-native into .reports/gpu.
set -eu
root=$(cd "$(dirname "$0")/../../../../../.." && pwd)
downloads="$root/.reports/tmp"
out="$root/.reports/gpu/$1"
mkdir -p "$out" "$downloads"
case "$1" in
  ios-sim)
    archive=wgpu-ios-aarch64-simulator-release.zip slice=ios-arm64_x86_64-simulator
    sum=750e706765bef3744313745194774d095c916fc21d2a0e7d4d7b0bc4d0c92789 ;;
  macos)
    archive=wgpu-macos-aarch64-release.zip slice=macos-arm64_x86_64
    sum=a5797a37b1adf720bcd5dcffb291edbbd5b7b14be0a3874c28e6393a655a7a3e ;;
esac
fetch() { # URL, sha256
  file="$downloads/$(basename "$1")"
  [ -f "$file" ] || curl -fsSL -o "$file" "$1"
  echo "$2  $file" | shasum -a 256 -c - >/dev/null
}
if [ ! -f "$out/lib/libwgpu_native.a" ]; then
  fetch "https://github.com/gfx-rs/wgpu-native/releases/download/v29.0.1.1/$archive" $sum
  unzip -qo "$file" -d "$out"
fi
if [ ! -d "$out/SDL3.framework" ]; then
  fetch https://github.com/libsdl-org/SDL/releases/download/release-3.4.22/SDL3-3.4.22.dmg \
    9f5e89a9280b25ed82fc74f647d56fc75e5aac10da3e79851db43c9725365231
  image="$downloads/sdl-image-$1"
  mkdir -p "$image"
  hdiutil attach -quiet -nobrowse -readonly -mountpoint "$image" "$file"
  cp -R "$image/SDL3.xcframework/$slice/SDL3.framework" "$out/"
  hdiutil detach -quiet "$image"
fi
