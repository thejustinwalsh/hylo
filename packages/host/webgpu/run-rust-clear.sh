#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../../.. && pwd)"
isolated_bun="$PWD/node_modules/@oven/bun-darwin-aarch64/bin/bun"
test -x "$isolated_bun" || { echo "Run ./setup.sh first to install the isolated Bun." >&2; exit 1; }
export CARGO_TARGET_DIR="$root/.reports/gpu-rust-target"
cargo build --locked --manifest-path "$root/native/gpu/Cargo.toml" --features metal
export HYLO_SDL3_LIB="$(pkg-config --variable=libdir sdl3)/libSDL3.dylib"
export HYLO_GPU_LIB="$CARGO_TARGET_DIR/debug/libhylo_gpu.dylib"
exec "$isolated_bun" rust-clear.ts
