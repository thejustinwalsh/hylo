#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
isolated_bun="$PWD/node_modules/@oven/bun-darwin-aarch64/bin/bun"
native="$PWD/node_modules/@wgpu-bun/darwin-arm64/lib"
test -x "$isolated_bun" && test -f .reports/libhylo_webgpu_window.dylib || {
  echo "Run ./setup.sh first." >&2
  exit 1
}
export WGPU_BUN_IMPL=wgpu-native
export WGPU_NATIVE_LIB="$native/libwgpu_native.dylib"
export WGPU_BUN_SHIM_LIB="$native/libwgpu_bun_shim.dylib"
entry=cube.ts
if [[ "${1:-}" == --r3f ]]; then
  entry=fiber.tsx
  shift
fi
exec "$isolated_bun" "$entry" "$@"
