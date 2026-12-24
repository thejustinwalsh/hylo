#!/bin/sh
# dom-library.sh macos|ios-sim|android: builds the library of the HTML layer for
# a target into .reports/blitz/<target>.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
here="$root/packages/host/runtime/hermes"
. "$here/test/target.sh"
case "$1" in
  macos) triple= file=libhylo_blitz_dom.dylib ;;
  ios-sim) triple=aarch64-apple-ios-sim file=libhylo_blitz_dom.dylib ;;
  android) triple=aarch64-linux-android file=libhylo_blitz_dom.so ;;
esac
target "$1"
options="-Wl,-install_name,@rpath/$file"
export CARGO_TARGET_DIR="$root/.reports/blitz"
if [ "$1" = android ]; then
  # The compilers of the C code inside the crates, and the linker.
  export CC_aarch64_linux_android="$ndk/aarch64-linux-android26-clang"
  export CXX_aarch64_linux_android="$ndk/aarch64-linux-android26-clang++"
  export AR_aarch64_linux_android="$ndk/llvm-ar"
  export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$ndk/aarch64-linux-android26-clang"
  options="-Wl,-z,max-page-size=16384,-soname,$file"
fi
bash "$root/packages/host/blitz-dom/patch-crates.sh"
cd "$root/packages/host/blitz-dom"
cargo rustc --lib --release --locked -j3 ${triple:+--target "$triple"} -- -C strip=none -C "link-arg=$options"
mkdir -p "$root/.reports/blitz/$1"
cp "$CARGO_TARGET_DIR/$triple/release/$file" "$root/.reports/blitz/$1/"
