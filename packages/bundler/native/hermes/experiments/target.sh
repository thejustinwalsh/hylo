# Sourced by the experiments. `target macos|ios|ios-sim|android` picks the compiler,
# the flags and the libraries. $h is the Hermes of toolchain.sh, or HERMES, another one of build-engine.sh.
root=$(cd "$(dirname "$0")/../../../../../.." && pwd)
hermes_folder="$root/packages/bundler/native/hermes"
h="${HERMES:-$root/.reports/hermes-$(cut -c1-8 "$hermes_folder/revision")}"
case "$h" in /*) ;; *) h="$root/$h" ;; esac
export TMPDIR="$root/.reports/tmp"
mkdir -p "$TMPDIR"

target() {
  [ -n "${HERMES:-}" ] || "$hermes_folder/toolchain.sh" "$1"
  case "$1" in
    macos)
      cc="clang -mmacosx-version-min=15.0"
      cxx="clang++ -mmacosx-version-min=15.0"
      swift="xcrun --sdk macosx swiftc -target arm64-apple-macosx15.0"
      link="-Wl,-dead_strip -framework Foundation -framework Network -L/usr/lib/swift"
      strip="strip -x" ;;
    ios | ios-sim)
      case $1 in ios) name=iphoneos triple=arm64-apple-ios16.0 ;; *) name=iphonesimulator triple=arm64-apple-ios16.0-simulator ;; esac
      sdk=$(xcrun --sdk $name --show-sdk-path)
      cc="xcrun --sdk $name clang -target $triple -isysroot $sdk"
      cxx="xcrun --sdk $name clang++ -target $triple -isysroot $sdk"
      swift="xcrun --sdk $name swiftc -target $triple"
      # An iPhone gives the main thread 1 MB, which 300 nested boxes fill. The simulator gives 8.
      link="-Wl,-dead_strip -Wl,-stack_size,0x800000 -framework Foundation -framework Network -L/usr/lib/swift"
      strip="strip -x" ;;
    android)
      ndk="${ANDROID_NDK_HOME:-$HOME/Library/Android/sdk/ndk/28.2.13676358}/toolchains/llvm/prebuilt/darwin-x86_64/bin"
      hard="-fstack-protector-strong -D_FORTIFY_SOURCE=2" # As the NDK does with CMake.
      cc="$ndk/aarch64-linux-android26-clang -fPIC $hard"
      cxx="$ndk/aarch64-linux-android26-clang++ -fPIC $hard"
      link="-Wl,--gc-sections -static-libstdc++ -llog"
      strip="$ndk/llvm-strip" ;;
  esac
  # An engine of HERMES_LLVM or HERMES_LTO needs the same compiler for everything.
  lto=
  if [ -f "$h/llvm" ]; then
    lto=$(cat "$h/llvm")
    cc="$root/.reports/llvm/$1-clang $lto" cxx="$root/.reports/llvm/$1-clang++ $lto"
    [ "$1" != android ] || cc="$cc -fPIC" cxx="$cxx -fPIC"
    [ "$1" != android ] || [ -z "$lto" ] || link="$link -Wl,--lto-O3 -Wl,--thinlto-jobs=${JOBS:-3}"
  fi
  include="-I$h/$1 -I$h/source/include -I$h/source/public -I$h/source/API -I$h/source/API/jsi
    -I$h/source/external/llvh/include -I$h/source/external/llvh/gen/include
    -I$h/configured/external/llvh/include"
  # The defines that the library was compiled with. They change the VM's layout.
  include="$include -DHERMESVM_ALLOW_CONCURRENT_GC -DHERMESVM_ALLOW_INLINE_ASM
    -DHERMESVM_INDIRECT_THREADING -DHERMES_CHECK_NATIVE_STACK -DHERMES_USE_BOOST_CONTEXT=1
    -DHERMES_ENABLE_UNICODE_REGEXP_PROPERTY_ESCAPES -DSTATIC_HERMES"
  [ ! -f "$h/defines" ] || include="$include $(cat "$h/defines")"
  # HYLO_CFLAGS has more of them, for experiments. The last -O counts.
  cflags="-O2 -DNDEBUG -w -ffunction-sections -fdata-sections $include ${HYLO_CFLAGS:-}"
  library="$h/$1/libhermes.a"
}

# Without -Xes6-block-scoping a closure in a loop sees the last value of a let.
# unit <name> <source> <output folder> [shermes options]: JavaScript to C.
unit() {
  name=$1 source=$2 into=$3
  shift 3
  "$h/host/shermes" -w -O -Xes6-block-scoping -emit-c "-exported-unit=$name" ${HYLO_SHERMES:-} "$@" "$source" -o "$into/$name.c"
}

# runner <output folder> <executable> <UNITS> <install function or ""> <objects...>
runner() {
  into=$1 executable=$2 units=$3 install=$4
  shift 4
  $cxx $cflags -std=c++17 "-DUNITS=$units" ${install:+-DINSTALL=$install} \
    -c "$hermes_folder/experiments/runner.cpp" -o "$into/$executable-runner.o"
  $cxx "$into/$executable-runner.o" "$@" "$library" $link -o "$into/$executable" 2>/dev/null
}
