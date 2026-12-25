#!/usr/bin/env bash
# Run a built Vite game in the native window. See run.ts for the options.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
webgpu="$here/../webgpu"
native="$webgpu/node_modules/@wgpu-bun/darwin-arm64/lib"
test -f "$here/target/release/libhylo_blitz_dom.dylib" || {
  echo "Run patch-crates.sh and cargo build --release --locked in $here first." >&2
  exit 1
}
export WGPU_BUN_IMPL=wgpu-native
export WGPU_NATIVE_LIB="$native/libwgpu_native.dylib"
export WGPU_BUN_SHIM_LIB="$native/libwgpu_bun_shim.dylib"
entry=run.ts
if [[ "${1:-}" == --splash-preview ]]; then
  entry=splash-preview.ts
  shift
fi
# Compare the document with Chrome.
if [[ "${1:-}" == --compare-css || "${1:-}" == --compare-dom || "${1:-}" == --compare-input ||
  "${1:-}" == --compare-audio ]]; then
  entry="${1#--compare-}-support.ts"
  shift
fi
if [[ "${1:-}" == --compare-canvas ]]; then
  shift
  exec node "$here/canvas-support.mjs" "$@"
fi
# Check that everything that Blitz offers is connected.
if [[ "${1:-}" == --check-api ]]; then
  entry=api-support.ts
  shift
fi
# Change a page in random order.
if [[ "${1:-}" == --check-mutations ]]; then
  entry=mutation-support.ts
  shift
fi
# Check the pointer, the gamepads and the window's state.
if [[ "${1:-}" == --check-window ]]; then
  entry=window-support.ts
  sdl="$(otool -L "$webgpu/.reports/libhylo_webgpu_window.dylib" | awk '/SDL3/ { print $1 }')"
  set -- "$sdl"
fi
if [[ "${1:-}" == --dev ]]; then
  entry=dev.ts
  shift
fi
exec "$webgpu/node_modules/@oven/bun-darwin-aarch64/bin/bun" "$here/$entry" "$@"
