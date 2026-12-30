#!/bin/sh
# Builds Hermes from a source folder. toolchain.sh does it for the pinned one, and
# HERMES=<output folder> makes the experiments and the tests use another.
#   build-engine.sh <source folder> <output folder> macos|ios-sim|ios|android...
# HERMES_JIT=1 includes the JIT, except on iOS, which does not allow one.
# HERMES_DEV=1 is for development: it has the debugger, and symbols beside the optimizations.
# HERMES_LEAN=1 is for a release: it has no compiler for JavaScript, so eval throws.
# HERMES_LTO=1 optimizes Hermes at link time with the LLVM 22 of llvm.sh, and writes machine code,
# so an app needs no special compiler. For experiments, HERMES_LTO=bitcode leaves that step to the
# app's link, and HERMES_LLVM=1 only changes the compiler. For those two <output folder>/llvm is
# there, and target.sh uses the same compiler.
# The compilers are always built, for the Mac.
# HERMES_OPTIONS has more options for CMake, for experiments. libhermesvm-config.h keeps those that
# change the VM's layout.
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
. "$root/packages/bundler/native/hermes/engine-stamp.sh"
before=$(git -C "$source" rev-parse --verify HEAD 2>/dev/null || true)
if [ -n "${HERMES_OPTIONS:-}" ] || ! git -C "$source" diff --quiet HEAD -- 2>/dev/null; then
  before=
fi
type=Release debugger=OFF
[ "${HERMES_DEV:-0}" = 0 ] || type=RelWithDebInfo debugger=ON
options="-G Ninja -DCMAKE_BUILD_TYPE=$type -DHERMES_ENABLE_DEBUGGER=$debugger -DHERMES_ENABLE_TEST_SUITE=OFF
  -DHERMES_ENABLE_NAPI=OFF -DHERMESVM_ALLOW_JIT=${HERMES_JIT:-0}
  -DJSI_UNSTABLE=ON ${HERMES_OPTIONS:-}"
# JSI_UNSTABLE has the structured clone with a transfer list, which workers need.
defines="-DJSI_UNSTABLE -DHERMES_ENABLE_INTL"
# The debugger brings the memory instrumentation, which changes the layout of objects.
[ "$debugger" = OFF ] || defines="$defines -DHERMES_ENABLE_DEBUGGER -DHERMES_MEMORY_INSTRUMENTATION"
echo "$defines" >"$out/defines"
rm -f "$out/llvm"
if [ "${HERMES_LLVM:-0}${HERMES_LTO:-0}" != 00 ]; then
  "$root/packages/bundler/native/hermes/llvm.sh" "$@"
  [ "${HERMES_LTO:-0}" = 0 ] && echo >"$out/llvm" || echo "-flto=thin" >"$out/llvm"
fi
# compilers <target>: CMake's options for them. Without the llvm file they are the system's.
compilers() {
  [ -f "$out/llvm" ] || return 0
  tools="$root/.reports/llvm"
  echo "-DCMAKE_C_COMPILER=$tools/$1-clang -DCMAKE_CXX_COMPILER=$tools/$1-clang++ -DCMAKE_ASM_COMPILER=$tools/$1-clang
    -DCMAKE_AR=$tools/ar -DCMAKE_RANLIB=$tools/ranlib -DCMAKE_C_FLAGS=$(cat "$out/llvm") -DCMAKE_CXX_FLAGS=$(cat "$out/llvm")"
}
build() { # folder, targets
  folder=$1
  shift
  cmake --build "$folder" --parallel "${JOBS:-3}" --target "$@"
}

# "configured" also has the headers that CMake writes.
cmake -S "$source" -B "$out/configured" $options -DHERMES_ENABLE_INTL=ON -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0
build "$out/configured" hermesc shermes
cp "$out/configured/bin/hermesc" "$out/configured/bin/shermes" "$out/host/"
for target in "$@"; do
  mkdir -p "$out/$target"
  folder="$out/build-$target"
  case "$target" in
    macos)
      if [ -f "$out/llvm" ]; then
        cmake -S "$source" -B "$folder" $options -DHERMES_ENABLE_INTL=ON -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0 $(compilers macos) \
          "-DIMPORT_HOST_COMPILERS=$out/configured/ImportHostCompilers.cmake"
      else
        folder="$out/configured"
      fi ;;
    ios-sim | ios)
      sdk=iphoneos
      [ "$target" = ios ] || sdk=iphonesimulator
      cmake -S "$source" -B "$folder" $options -DHERMES_ENABLE_INTL=ON -DHERMESVM_ALLOW_JIT=0 -DCMAKE_SYSTEM_NAME=iOS "-DCMAKE_OSX_SYSROOT=$sdk" \
        -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=16.0 -DHERMES_ENABLE_TOOLS=OFF $(compilers "$target") \
        "-DIMPORT_HOST_COMPILERS=$out/configured/ImportHostCompilers.cmake" ;;
    android)
      ndk="${ANDROID_NDK_HOME:-$HOME/Library/Android/sdk/ndk/28.2.13676358}"
      system="-DCMAKE_TOOLCHAIN_FILE=$ndk/build/cmake/android.toolchain.cmake -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-26"
      # The NDK's file for CMake insists on the NDK's clang.
      [ ! -f "$out/llvm" ] || system="-DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=aarch64 -DCMAKE_POSITION_INDEPENDENT_CODE=ON $(compilers android)"
      # HERMES_UNICODE_LITE: without Java, Android has no ICU to call.
      # CMake's option for Intl brings a library of Meta's, fbjni. The define alone leaves out what
      # Intl asks of the system, and intl-android.cpp of the host has that.
      cmake -S "$source" -B "$folder" $options $system -DHERMES_ENABLE_INTL=OFF -DHERMES_ENABLE_TOOLS=OFF \
        "-DCMAKE_CXX_FLAGS=$(cat "$out/llvm" 2>/dev/null) -DHERMES_ENABLE_INTL" \
        -DHERMES_IS_ANDROID=OFF -DHERMES_UNICODE_LITE=ON \
        "-DIMPORT_HOST_COMPILERS=$out/configured/ImportHostCompilers.cmake" ;;
    *) echo "unknown target $target" >&2; exit 1 ;;
  esac
  vm=hermesvm_a
  [ "${HERMES_LEAN:-0}" = 0 ] || vm=hermesvmlean_a
  build "$folder" $vm jsi
  cp "$folder/lib/config/libhermesvm-config.h" "$out/$target/"
  # hermesvm_a has all of the VM and the compiler, and hermesvmlean_a only the VM. Beside it are JSI, Boost and the
  # JIT's assembler.
  libraries=$(find "$folder" -name "lib$vm.a" -o -name 'libjsi.a' -o -name 'libboost_context.a' -o -name 'libasmjit.a')
  if [ "$target" = android ]; then
    ar=$(ls "$ndk"/toolchains/llvm/prebuilt/*/bin/llvm-ar | head -1)
    [ ! -f "$out/llvm" ] || ar="$root/.reports/llvm/ar"
    { echo "create $out/$target/libhermes.a"
      for library in $libraries; do echo "addlib $library"; done
      echo save; echo end; } | "$ar" -M
  elif [ -f "$out/llvm" ]; then
    "$root/.reports/llvm/libtool" -static -no_warning_for_no_symbols -o "$out/$target/libhermes.a" $libraries
  else
    xcrun libtool -static -no_warning_for_no_symbols -o "$out/$target/libhermes.a" $libraries
  fi
  if [ "${HERMES_LTO:-0}" = 1 ]; then
    # One object of machine code, optimized as a whole. Every compiler and linker takes it.
    # Our own code calls functions that Hermes hides.
    all="-Wl,-force_load,$out/$target/libhermes.a -Wl,-keep_private_externs"
    [ "$target" != android ] || all="-Wl,--whole-archive $out/$target/libhermes.a"
    "$root/.reports/llvm/$target-clang++" -flto=thin -O3 -r -nostdlib $all -o "$out/$target/hermes.o"
    if [ "$target" != android ]; then
      # That also shows the names that LTO gave to its own data, such as .str, many times.
      "$root/.reports/llvm/nm" --defined-only --extern-only --format=just-symbols "$out/$target/hermes.o" |
        sort | uniq -d >"$out/$target/local"
      "$root/.reports/llvm/objcopy" "--localize-symbols=$out/$target/local" "$out/$target/hermes.o"
      rm "$out/$target/local"
    fi
    rm "$out/$target/libhermes.a"
    "$root/.reports/llvm/ar" rcs "$out/$target/libhermes.a" "$out/$target/hermes.o"
    rm "$out/$target/hermes.o"
  fi
  stamp="$out/$target/engine.stamp"
  rm -f "$stamp"
  if [ -n "$before" ] && [ "$before" = "$(git -C "$source" rev-parse --verify HEAD)" ]; then
    # Only the lean, JIT-free, ThinLTO build can fulfill a default release request.
    profile=custom
    if [ "$type" = Release ] && [ "$vm" = hermesvmlean_a ] &&
      [ "${HERMES_JIT:-0}" = 0 ] && [ "${HERMES_LTO:-0}" = 1 ]; then
      profile=release
    fi
    echo "$profile" >"$out/$target/profile"
    engine_stamp "$out" "$target" >"$stamp.tmp"
    mv "$stamp.tmp" "$stamp"
  fi
  echo "built $target"
done
[ "${HERMES_LTO:-0}" != 1 ] || rm "$out/llvm"
