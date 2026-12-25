#!/bin/sh
# sdl-static.sh ios|ios-sim: builds SDL3 as an archive into .reports/gpu/<target>/lib, with
# its headers in include/SDL3. SDL's own download has only a framework. What the host
# does not use is left out: Apple asks each app that contains camera or Bluetooth
# code why it needs them.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
out="$root/.reports/gpu/$1"
source="$root/.reports/sdl/SDL3-3.4.22"
file="$root/.reports/sdl/SDL3-3.4.22.tar.gz"
sum=60311d7eb782ba4db8dcf29c01c25e04071973a464a31dd96016dcdbe3ec9427
[ ! -f "$out/lib/libSDL3.a" ] || exit 0
case $1 in ios) sdk=iphoneos ;; ios-sim) sdk=iphonesimulator ;; *) echo "ios or ios-sim" >&2; exit 1 ;; esac
if [ ! -d "$source" ]; then
  mkdir -p "$root/.reports/sdl"
  [ -f "$file" ] || curl -fsSL -o "$file" \
    https://github.com/libsdl-org/SDL/releases/download/release-3.4.22/SDL3-3.4.22.tar.gz
  echo "$sum  $file" | shasum -a 256 -c - >/dev/null
  tar -xzf "$file" -C "$root/.reports/sdl"
fi
build="$root/.reports/sdl/$1"
cmake -G Ninja -S "$source" -B "$build" -DCMAKE_BUILD_TYPE=Release -DCMAKE_SYSTEM_NAME=iOS \
  -DCMAKE_OSX_SYSROOT=$sdk -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=16.0 \
  -DCMAKE_C_FLAGS="-ffunction-sections -fdata-sections" -DCMAKE_OBJC_FLAGS="-ffunction-sections -fdata-sections" \
  -DSDL_SHARED=OFF -DSDL_STATIC=ON -DSDL_TEST_LIBRARY=OFF -DSDL_TESTS=OFF -DSDL_EXAMPLES=OFF \
  -DSDL_CAMERA=OFF -DSDL_HIDAPI=OFF -DSDL_GPU=OFF -DSDL_RENDER=OFF -DSDL_AUDIO=OFF >"$build.log" 2>&1 ||
  { tail -20 "$build.log"; exit 1; }
cmake --build "$build" -j "${JOBS:-3}" >>"$build.log" 2>&1 || { grep -A5 "error" "$build.log" | head -20; exit 1; }
mkdir -p "$out/lib" "$out/include"
cp "$build/libSDL3.a" "$out/lib/"
cp -R "$source/include/SDL3" "$out/include/"
echo "built SDL3 for $1"
