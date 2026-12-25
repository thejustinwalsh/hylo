# Sourced after target.sh. rust_library macos|ios-sim|android <crate's folder>
# <name>: builds lib<name> for a target into .reports/blitz/<target>. On iOS it is an
# archive, for an app that is one executable: iOS does not accept loose dylibs.
rust_library() {
  case "$1" in
    macos) triple= file=lib$3.dylib ;;
    ios-sim) triple=aarch64-apple-ios-sim file=lib$3.a ;;
    android) triple=aarch64-linux-android file=lib$3.so ;;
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
  kind="-C link-arg=$options" type="--crate-type cdylib"
  [ "$1" != ios-sim ] || { kind= type="--crate-type staticlib" && export IPHONEOS_DEPLOYMENT_TARGET=16.0; }
  # shellcheck disable=SC2086
  (cd "$2" && cargo rustc --lib --release --locked "-j${JOBS:-3}" $type ${triple:+--target "$triple"} -- -C strip=none $kind)
  mkdir -p "$root/.reports/blitz/$1"
  cp "$CARGO_TARGET_DIR/$triple/release/$file" "$root/.reports/blitz/$1/"
}
