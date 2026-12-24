#!/usr/bin/env bash
# Build this crate as a static library, for an app that links wgpu-native and Blitz into itself.
# Usage: build-static.sh ios|ios-simulator|android [output folder]   (all three are for arm64)
# Needs the Rust target, and libclang. iOS needs Xcode, and Android ANDROID_NDK_HOME.
# The last lines name the system libraries that the app must link.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
case "${1:-}" in
  ios) target=aarch64-apple-ios ;;
  ios-simulator) target=aarch64-apple-ios-sim ;;
  android) target=aarch64-linux-android ;;
  *) sed -n 2,6p "$0" >&2; exit 2 ;;
esac
out="${2:-$here/target/static/$1}"
if [[ $1 != android ]]; then
  export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.0}"
else
  # API 29 is the first with AFontMatcher, which finds the fonts of the system.
  api="${ANDROID_API:-29}"
  tools=("${ANDROID_NDK_HOME:?Set it to the folder of an Android NDK}"/toolchains/llvm/prebuilt/*)
  export CC_aarch64_linux_android="${tools[0]}/bin/aarch64-linux-android$api-clang"
  export AR_aarch64_linux_android="${tools[0]}/bin/llvm-ar"
  export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$CC_aarch64_linux_android"
  export BINDGEN_EXTRA_CLANG_ARGS="--sysroot=${tools[0]}/sysroot"
fi
bash "$here/fetch.sh"
cargo rustc --release --locked --target "$target" --crate-type staticlib \
  --manifest-path "$here/Cargo.toml" -- --print native-static-libs
mkdir -p "$out"
cp -f "${CARGO_TARGET_DIR:-$here/target}/$target/release/libhylo_one_wgpu.a" "$out/"
ls -l "$out"
