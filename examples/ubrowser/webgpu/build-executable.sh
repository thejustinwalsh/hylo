#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mode="${1:-aot}"
case "$mode" in
  aot) flags=(--aot) ;;
  jit) flags=(--no-aot) ;;
  *) echo "Usage: $0 [aot|jit] [cube|audio]" >&2; exit 2 ;;
esac
variant="${2:-cube}"
case "$variant" in
  cube) entry=./cube.ts; suffix="" ;;
  audio) entry=./audio/scene.ts; suffix="-audio"; test -f audio/node_modules/node-web-audio-api/LICENSE || { echo "Run npm --prefix audio ci --ignore-scripts first." >&2; exit 1; } ;;
  *) echo "Usage: $0 [aot|jit] [cube|audio]" >&2; exit 2 ;;
esac
bun="$PWD/node_modules/@oven/bun-darwin-aarch64/bin/bun"
wgpu="$PWD/node_modules/@wgpu-bun/darwin-arm64"
sdl_lib="$(pkg-config --variable=libdir sdl3)/libSDL3.0.dylib"
test -x "$bun" && test -f "$wgpu/lib/libwgpu_native.dylib" && test -f "$sdl_lib" || {
  echo "Run ./setup.sh first." >&2
  exit 1
}
mkdir -p .reports
stage="$(mktemp -d "$PWD/.reports/executable.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/lib" "$stage/licenses"
cp "$wgpu/lib/libwgpu_native.dylib" "$wgpu/lib/libwgpu_bun_shim.dylib" "$sdl_lib" "$stage/lib/"
# Each dependency loads relative to the installed shim, independent of Homebrew,
# npm, the location of the source checkout, and the application's working directory.
clang -std=c17 -Wall -Wextra -Werror -dynamiclib -install_name @rpath/libhylo_webgpu_window.dylib \
  $(pkg-config --cflags sdl3) -I"$wgpu/include" window.c \
  "$stage/lib/libSDL3.0.dylib" "$stage/lib/libwgpu_native.dylib" \
  -Wl,-rpath,@loader_path -o "$stage/lib/libhylo_webgpu_window.dylib"
sdl_id="$(otool -D "$sdl_lib" | tail -1)"
install_name_tool -change "$sdl_id" @loader_path/libSDL3.0.dylib "$stage/lib/libhylo_webgpu_window.dylib"
codesign --force --sign - "$stage/lib/libhylo_webgpu_window.dylib"
cp ../../../LICENSE "$stage/licenses/Hylo-LICENSE"
cp ../../../THIRD_PARTY.md "$stage/licenses/THIRD_PARTY.md"
cp node_modules/three/LICENSE "$stage/licenses/Three-LICENSE"
cp node_modules/wgpu-bun/LICENSE "$stage/licenses/wgpu-bun-LICENSE"
cp "$wgpu/LICENSE-WGPU-NATIVE" "$stage/licenses/wgpu-native-LICENSE"
# Homebrew's source distribution includes the zlib license of this SDL build.
sdl_prefix="$(pkg-config --variable=prefix sdl3)"
cp "$sdl_prefix/LICENSE.txt" "$stage/licenses/SDL-LICENSE"
cp node_modules/@oven/bun-darwin-aarch64/README.md "$stage/licenses/Bun-README.md"
if [[ "$variant" == audio ]]; then
  cp audio/node_modules/node-web-audio-api/LICENSE "$stage/licenses/node-web-audio-api-LICENSE"
fi
"$bun" build "$entry" --compile "${flags[@]}" --legal-comments=eof --outfile "$stage/hylo-three"
# Update the local generated product only after the complete build succeeds.
output="$PWD/.reports/standalone-$mode$suffix"
mkdir -p "$output/lib" "$output/licenses"
cp -f "$stage/lib/"* "$output/lib/"
cp -f "$stage/licenses/"* "$output/licenses/"
mv "$stage/hylo-three" "$output/hylo-three"
echo "Built $output/hylo-three ($mode)"
