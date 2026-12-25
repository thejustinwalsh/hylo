#!/bin/sh
# libraries.sh ios|ios-sim|macos|android: fetches SDL3 and wgpu-native into .reports/gpu.
set -eu
root=$(cd "$(dirname "$0")/../../../../../.." && pwd)
downloads="$root/.reports/tmp"
out="$root/.reports/gpu/$1"
mkdir -p "$out" "$downloads"
# An app for a real iPhone has wgpu in the Rust library, and SDL from sdl-static.sh. It needs
# only the headers, which are the same for each system.
if [ "$1" = ios ]; then
  [ -d "$out/include/webgpu" ] && exit
  "$0" ios-sim
  mkdir -p "$out/include"
  cp -R "$root/.reports/gpu/ios-sim/include/webgpu" "$out/include/"
  exit
fi
case "$1" in
  android)
    archive=wgpu-android-aarch64-release.zip
    sum=721741f1b05a20c1738166bedf7a5efb2ba4b382da689526d3fc33de22bdd573 ;;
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
if [ "$1" = android ]; then
  # SDL's Java classes, headers and library: sdl/classes.jar, include/SDL3 and lib.
  if [ ! -f "$out/lib/libSDL3.so" ]; then
    fetch https://github.com/libsdl-org/SDL/releases/download/release-3.4.22/SDL3-devel-3.4.22-android.zip \
      803fe14168ce74c638b16a1188d845e893cc52f934795af4cd934861907c3907
    unzip -qo "$file" SDL3-3.4.22.aar -d "$out"
    unzip -qo "$out/SDL3-3.4.22.aar" -d "$out/sdl"
    cp -R "$out/sdl/prefab/modules/SDL3-Headers/include/SDL3" "$out/include/"
    cp "$out/sdl/prefab/modules/SDL3-shared/libs/android.arm64-v8a/libSDL3.so" "$out/lib/"
  fi
elif [ ! -d "$out/SDL3.framework" ]; then
  fetch https://github.com/libsdl-org/SDL/releases/download/release-3.4.22/SDL3-3.4.22.dmg \
    9f5e89a9280b25ed82fc74f647d56fc75e5aac10da3e79851db43c9725365231
  image="$downloads/sdl-image-$1"
  mkdir -p "$image"
  hdiutil attach -quiet -nobrowse -readonly -mountpoint "$image" "$file"
  cp -R "$image/SDL3.xcframework/$slice/SDL3.framework" "$out/"
  hdiutil detach -quiet "$image"
fi
