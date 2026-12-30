#!/bin/sh
# llvm.sh [targets...]: puts LLVM 22's target compilers in .reports/llvm, for link-time optimization
# across C, C++ and Rust. All bitcode must come from one LLVM, and Rust 1.97 has LLVM 22, while
# Apple's clang is based on LLVM 21 and the one of the Android NDK 28 on LLVM 19.
# It takes clang from Homebrew's llvm@22 (or LLVM22), and the headers and libraries of the systems
# from Xcode and the NDK. Android's linker is Rust's lld. For Apple it is Xcode's own, with LLVM 22's
# libLTO: lld 22 cannot read the library lists of Xcode 27's SDKs.
# The scripts there are <target>-clang and <target>-clang++, for macos, ios, ios-sim and android.
# HYLO_LLVM_FLAGS has more flags for them, for experiments.
set -eu
root=$(cd "$(dirname "$0")/../../../.." && pwd)
out="$root/.reports/llvm"
llvm="${LLVM22:-/opt/homebrew/opt/llvm@22}"
"$llvm/bin/clang" --version | grep -q "clang version 22\." || { echo "Set LLVM22 to a folder of LLVM 22" >&2; exit 1; }
mkdir -p "$out"
[ "$#" -gt 0 ] || set -- macos ios ios-sim android
for target in "$@"; do
  case $target in
    macos) sdk=macosx triple=arm64-apple-macosx15.0 ;;
    ios) sdk=iphoneos triple=arm64-apple-ios16.0 ;;
    ios-sim) sdk=iphonesimulator triple=arm64-apple-ios16.0-simulator ;;
    android) sdk= triple=aarch64-linux-android${ANDROID_API:-26} ;;
    *) echo "Unknown LLVM target: $target" >&2; exit 1 ;;
  esac
  if [ -n "$sdk" ]; then
    system="-isysroot $(xcrun --sdk $sdk --show-sdk-path)"
    linker="--ld-path=$(xcrun -f ld) -Wl,-lto_library,$llvm/lib/libLTO.dylib"
  else
    rust=$(rustc +1.97.1 --print sysroot)
    ndk=$(ls -d "${ANDROID_NDK_HOME:-$HOME/Library/Android/sdk/ndk/28.2.13676358}"/toolchains/llvm/prebuilt/*)
    mkdir -p "$out/lld" "$out/android/lib"
    ln -sfn "$rust/lib/rustlib/aarch64-apple-darwin/bin/rust-lld" "$out/lld/ld.lld"
    # clang's own headers, with the NDK's runtime.
    ln -sfn "$("$llvm/bin/clang" -print-resource-dir)/include" "$out/android/include"
    ln -sfn "$(ls -d "$ndk"/lib/clang/*/lib/linux)" "$out/android/lib/linux"
    # The NDK's file for CMake hardens the code like this, and these scripts take its place.
    system="--sysroot=$ndk/sysroot -resource-dir $out/android -L$out/android/lib/linux/aarch64
      -fstack-protector-strong -D_FORTIFY_SOURCE=2"
    system=$(echo $system)
    linker="--ld-path=$out/lld/ld.lld"
  fi
  for name in clang clang++; do
    # clang warns when it only compiles, because the linker is then unused.
    cat >"$out/$target-$name" <<END
#!/bin/sh
exec "$llvm/bin/$name" --target=$triple $system $linker -Wno-unused-command-line-argument \${HYLO_LLVM_FLAGS:-} "\$@"
END
    chmod +x "$out/$target-$name"
  done
done
ln -sfn "$llvm/bin/llvm-libtool-darwin" "$out/libtool"
for name in ar ranlib nm strip objcopy; do ln -sfn "$llvm/bin/llvm-$name" "$out/$name"; done
