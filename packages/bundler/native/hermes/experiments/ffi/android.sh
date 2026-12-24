#!/bin/sh
# B: the program of A on Android. android.sh [name of an existing emulator]
# Without a name it only builds. The emulator starts read-only and without a window.
set -eu
. "$(dirname "$0")/../target.sh"
out="$root/.reports/experiments/ffi-android"
"$hermes_folder/experiments/ffi/build.sh" android "$out"
target android
$cc -O2 -fPIE -pie "$hermes_folder/experiments/ffi/android.c" -o "$out/pointers"
$cxx $cflags -std=c++17 -c "$hermes_folder/experiments/ffi/jni.cpp" -o "$out/jni.o"
$cxx -shared "$out/ffi.o" "$out/app.o" "$out/probe.o" "$out/runner.o" "$out/jni.o" "$library" $link \
  -Wl,-z,max-page-size=16384 -o "$out/libhylo.so"
$strip "$out/libhylo.so"
echo "android library: $(stat -f %z "$out/libhylo.so") bytes"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
java="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
"$java/bin/javac" --release 11 -d "$out" "$hermes_folder/experiments/ffi/Hylo.java"
JAVA_HOME="$java" "$sdk/build-tools/36.0.0/d8" --min-api 26 --output "$out/hylo.jar" "$out/Hylo.class"
[ -n "${1:-}" ] || exit 0
port=5682
adb="$sdk/platform-tools/adb -s emulator-$port"
"$sdk/emulator/emulator" -avd "$1" -port $port -read-only -no-window -no-audio -no-snapshot \
  -no-boot-anim -cores 2 -memory 2048 > "$TMPDIR/emulator.log" 2>&1 &
emulator=$!
trap '$adb emu kill >/dev/null 2>&1; kill $emulator 2>/dev/null' EXIT
waited=0
until [ "$($adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do
  sleep 5
  waited=$((waited + 5))
  kill -0 $emulator || { tail -5 "$TMPDIR/emulator.log"; exit 1; }
  [ $waited -lt 900 ] || { echo "the emulator did not start in 900 s"; exit 1; }
done
folder=/data/local/tmp/hylo
$adb shell mkdir -p $folder
for file in "$out/libhylo.so" "$out/hylo.jar" "$out/pointers" ${2:-}; do
  $adb push "$file" $folder/ >/dev/null 2>&1
done
echo "Android $($adb shell getprop ro.build.version.release), $($adb shell getprop ro.product.cpu.abi)"
echo "== in a Java process"
$adb shell "CLASSPATH=$folder/hylo.jar app_process $folder Hylo $folder/libhylo.so" || echo "exit $?"
echo "== pointers"
$adb shell "cd $folder && ./pointers $folder/pointers" || echo "exit $?"
if [ -n "${2:-}" ]; then
  echo "== $(basename "$2")"
  $adb shell "cd $folder && chmod 755 $(basename "$2") && ./$(basename "$2")" || echo "exit $?"
fi
