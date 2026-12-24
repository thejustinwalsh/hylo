#!/bin/sh
# Fetches SDL3 and wgpu-native for the iOS Simulator into .reports/gpu.
set -eu
root=$(cd "$(dirname "$0")/../../../../../.." && pwd)
out="$root/.reports/gpu"
downloads="$root/.reports/tmp"
mkdir -p "$out/sdl" "$out/ios-sim" "$downloads"
fetch() { # URL, sha256
  file="$downloads/$(basename "$1")"
  [ -f "$file" ] || curl -fsSL -o "$file" "$1"
  echo "$2  $file" | shasum -a 256 -c - >/dev/null
}
if [ ! -f "$out/ios-sim/lib/libwgpu_native.a" ]; then
  fetch https://github.com/gfx-rs/wgpu-native/releases/download/v29.0.1.1/wgpu-ios-aarch64-simulator-release.zip \
    750e706765bef3744313745194774d095c916fc21d2a0e7d4d7b0bc4d0c92789
  unzip -qo "$file" -d "$out/ios-sim"
fi
if [ ! -d "$out/sdl/SDL3.framework" ]; then
  fetch https://github.com/libsdl-org/SDL/releases/download/release-3.4.22/SDL3-3.4.22.dmg \
    9f5e89a9280b25ed82fc74f647d56fc75e5aac10da3e79851db43c9725365231
  mkdir -p "$downloads/sdl-image"
  hdiutil attach -quiet -nobrowse -readonly -mountpoint "$downloads/sdl-image" "$file"
  cp -R "$downloads/sdl-image/SDL3.xcframework/ios-arm64_x86_64-simulator/SDL3.framework" "$out/sdl/"
  hdiutil detach -quiet "$downloads/sdl-image"
fi
