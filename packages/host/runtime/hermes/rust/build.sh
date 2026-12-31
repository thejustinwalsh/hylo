#!/bin/sh
# build.sh macos|ios|ios-sim|android: builds the library for a target into .reports/rust/<target>.
# HYLO_LTO=1 leaves the optimization to the linker: the library is LLVM bitcode, for the
# programs of llvm.sh. It needs the Rust target, and libclang (LIBCLANG_PATH).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
export CARGO_TARGET_DIR="$root/.reports/rust-build" TMPDIR="$root/.reports/tmp"
export LIBCLANG_PATH="${LIBCLANG_PATH:-/opt/homebrew/opt/llvm@22/lib}"
case $1 in
  macos) triple=aarch64-apple-darwin; export MACOSX_DEPLOYMENT_TARGET=15.0 ;;
  ios) triple=aarch64-apple-ios; export IPHONEOS_DEPLOYMENT_TARGET=16.0 ;;
  ios-sim) triple=aarch64-apple-ios-sim; export IPHONEOS_DEPLOYMENT_TARGET=16.0 ;;
  android)
    triple=aarch64-linux-android
    ndk=$(ls -d "${ANDROID_NDK_HOME:-$HOME/Library/Android/sdk/ndk/28.2.13676358}"/toolchains/llvm/prebuilt/*)
    # API 29 is the first with AFontMatcher, which finds the fonts of the system.
    api=${ANDROID_API:-26}
    export CC_aarch64_linux_android="$ndk/bin/aarch64-linux-android$api-clang"
    export CXX_aarch64_linux_android="$ndk/bin/aarch64-linux-android$api-clang++"
    export AR_aarch64_linux_android="$ndk/bin/llvm-ar"
    export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$CC_aarch64_linux_android"
    export BINDGEN_EXTRA_CLANG_ARGS="--sysroot=$ndk/sysroot" ;;
esac
# Rust keeps the names of source files for its messages. They must not name this machine's folders.
rename() { flags="${flags:+$flags }--remap-path-prefix=$1=$2"; }
flags=
rename "$root" /hylo
rename "${CARGO_HOME:-$HOME/.cargo}" /cargo
rename "$(rustc --print sysroot)" /rust
rename "$(cd "$(rustc --print sysroot)" && pwd -P)" /rust
export RUSTFLAGS="$flags"
out="${HYLO_RUST_OUT:-$root/.reports/rust${HYLO_LTO:+-lto}/$1}"
if [ -n "${HYLO_LTO:-}" ]; then
  export CARGO_PROFILE_RELEASE_LTO=off RUSTFLAGS="$flags -Clinker-plugin-lto" CARGO_TARGET_DIR="$root/.reports/rust-build-lto"
fi
bash "$here/../../../one-wgpu/fetch.sh"
# The crate of ../../../one-wgpu, but for linking into this library.
one="$here/../../../one-wgpu/Cargo.toml"
mkdir -p "$here/one-wgpu"
sed -e '/^\[patch/,$d' -e 's/crate-type = \["cdylib"\]/crate-type = ["rlib"]/' \
  -e 's|"\.\./blitz-dom/|"../../../../blitz-dom/|' -e 's|"vendor/|"../../../../one-wgpu/vendor/|' \
  "$one" >"$here/one-wgpu/Cargo.toml.new"
grep -q '"rlib"' "$here/one-wgpu/Cargo.toml.new" || { echo "$one has another crate-type now" >&2; exit 1; }
# Cargo builds again when the file is newer.
cmp -s "$here/one-wgpu/Cargo.toml.new" "$here/one-wgpu/Cargo.toml" ||
  cp "$here/one-wgpu/Cargo.toml.new" "$here/one-wgpu/Cargo.toml"
rm "$here/one-wgpu/Cargo.toml.new"
(cd "$here" && cargo rustc --lib --release -j"${JOBS:-3}" --target "$triple" -- --print native-static-libs)
mkdir -p "$out"
cp "$CARGO_TARGET_DIR/$triple/release/libhylo_app_rust.a" "$out/"
ls -l "$out"
