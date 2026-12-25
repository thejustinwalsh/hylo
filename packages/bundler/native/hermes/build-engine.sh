#!/bin/sh
# Builds Hermes from a source folder. toolchain.sh does it for the pinned one, and
# HERMES=<output folder> makes the experiments and the tests use another.
#   build-engine.sh <source folder> <output folder> macos|ios-sim|ios|android...
# HERMES_JIT=1 includes the JIT, except on iOS, which does not allow one.
# HERMES_DEV=1 is for development: it has the debugger, and symbols beside the optimizations.
# The compilers are always built, for the Mac.
# JOBS is the number of compiler processes, 3 without it.
set -eu
source=$(cd "$1" && pwd)
mkdir -p "$2"
out=$(cd "$2" && pwd)
shift 2
root=$(cd "$(dirname "$0")/../../../.." && pwd)
export TMPDIR="$root/.reports/tmp"
mkdir -p "$TMPDIR" "$out/host"
[ "$source" = "$out/source" ] || { rm -f "$out/source"; ln -s "$source" "$out/source"; }
type=Release debugger=OFF
[ "${HERMES_DEV:-0}" = 0 ] || type=RelWithDebInfo debugger=ON
options="-G Ninja -DCMAKE_BUILD_TYPE=$type -DHERMES_ENABLE_DEBUGGER=$debugger -DHERMES_ENABLE_TEST_SUITE=OFF
  -DHERMES_ENABLE_NAPI=OFF -DHERMES_ENABLE_INTL=OFF -DHERMESVM_ALLOW_JIT=${HERMES_JIT:-0}
  -DJSI_UNSTABLE=ON"
# JSI_UNSTABLE has the structured clone with a transfer list, which workers need.
defines="-DJSI_UNSTABLE"
[ "$debugger" = OFF ] || defines="$defines -DHERMES_ENABLE_DEBUGGER"
echo "$defines" >"$out/defines"
build() { # folder, targets
  folder=$1
  shift
  cmake --build "$folder" --parallel "${JOBS:-3}" --target "$@"
}

# "configured" also has the headers that CMake writes.
cmake -S "$source" -B "$out/configured" $options -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0
build "$out/configured" hermesc shermes
cp "$out/configured/bin/hermesc" "$out/configured/bin/shermes" "$out/host/"
for target in "$@"; do
  mkdir -p "$out/$target"
  folder="$out/build-$target"
  case "$target" in
    macos) folder="$out/configured" ;;
    ios-sim | ios)
      sdk=iphoneos
      [ "$target" = ios ] || sdk=iphonesimulator
      cmake -S "$source" -B "$folder" $options -DHERMESVM_ALLOW_JIT=0 -DCMAKE_SYSTEM_NAME=iOS "-DCMAKE_OSX_SYSROOT=$sdk" \
        -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=16.0 -DHERMES_ENABLE_TOOLS=OFF \
        "-DIMPORT_HOST_COMPILERS=$out/configured/ImportHostCompilers.cmake" ;;
    android)
      ndk="${ANDROID_NDK_HOME:-$HOME/Library/Android/sdk/ndk/28.2.13676358}"
      # HERMES_UNICODE_LITE: without Java, Android has no ICU to call.
      cmake -S "$source" -B "$folder" $options "-DCMAKE_TOOLCHAIN_FILE=$ndk/build/cmake/android.toolchain.cmake" \
        -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-26 -DHERMES_ENABLE_TOOLS=OFF \
        -DHERMES_IS_ANDROID=OFF -DHERMES_UNICODE_LITE=ON \
        "-DIMPORT_HOST_COMPILERS=$out/configured/ImportHostCompilers.cmake" ;;
    *) echo "unknown target $target" >&2; exit 1 ;;
  esac
  build "$folder" hermesvm_a jsi
  cp "$folder/lib/config/libhermesvm-config.h" "$out/$target/"
  # hermesvm_a has all of the VM and the compiler. Beside it are JSI, Boost and the
  # JIT's assembler.
  libraries=$(find "$folder" -name 'libhermesvm_a.a' -o -name 'libjsi.a' -o -name 'libboost_context.a' -o -name 'libasmjit.a')
  if [ "$target" = android ]; then
    bin=$(ls -d "$ndk"/toolchains/llvm/prebuilt/*/bin | head -1)
    { echo "create $out/$target/libhermes.a"
      for library in $libraries; do echo "addlib $library"; done
      echo save; echo end; } | "$bin/llvm-ar" -M
  else
    xcrun libtool -static -no_warning_for_no_symbols -o "$out/$target/libhermes.a" $libraries
  fi
  echo "built $target"
done
