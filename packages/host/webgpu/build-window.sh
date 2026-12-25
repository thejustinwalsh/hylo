#!/usr/bin/env bash
# Build the relocatable window library into a folder that has libwgpu_native.dylib.
# Every library loads relative to the window library, not from Homebrew or npm.
set -euo pipefail
out="$(cd "$1" && pwd)"
cd "$(dirname "$0")"
sdl_lib="$(pkg-config --variable=libdir sdl3)/libSDL3.0.dylib"
cp -f "$sdl_lib" "$out/"
clang -std=c17 -Wall -Wextra -Werror -dynamiclib -install_name @rpath/libhylo_webgpu_window.dylib \
  $(pkg-config --cflags sdl3) -I"$PWD/node_modules/@wgpu-bun/darwin-arm64/include" window.c surface.c audio-device.c -fno-objc-arc shaders.m -framework AppKit -framework Metal -framework Foundation -framework CoreAudio -framework AudioToolbox \
  "$out/libSDL3.0.dylib" "$out/libwgpu_native.dylib" \
  -Wl,-rpath,@loader_path -o "$out/libhylo_webgpu_window.dylib"
install_name_tool -change "$(otool -D "$sdl_lib" | tail -1)" @loader_path/libSDL3.0.dylib "$out/libhylo_webgpu_window.dylib"
codesign --force --sign - "$out/libhylo_webgpu_window.dylib"
