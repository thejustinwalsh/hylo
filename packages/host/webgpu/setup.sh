#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  echo "The current visible-window prototype is only verified on macOS arm64." >&2
  exit 1
fi
command -v clang >/dev/null
pkg-config --exists sdl3 || { echo "Install SDL3 (Homebrew: brew install sdl3) and pkg-config." >&2; exit 1; }
npm ci --ignore-scripts
native="$PWD/node_modules/@wgpu-bun/darwin-arm64"
test -e "$native/lib/libwgpu_native.dylib"
test -e "$native/include/webgpu.h"
mkdir -p .reports
# Link the same pinned shared library that the isolated Bun runner loads.
clang -std=c17 -Wall -Wextra -Werror -dynamiclib \
  $(pkg-config --cflags sdl3) -I"$native/include" window.c surface.c audio-device.c -fno-objc-arc shaders.m -framework AppKit -framework Metal -framework Foundation -framework CoreAudio -framework AudioToolbox \
  $(pkg-config --libs sdl3) "$native/lib/libwgpu_native.dylib" \
  -Wl,-rpath,"$native/lib" -o .reports/libhylo_webgpu_window.dylib
