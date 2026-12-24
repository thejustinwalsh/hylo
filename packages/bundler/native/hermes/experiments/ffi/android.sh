#!/bin/sh
# B: the program of A on Android. android.sh [name of an existing emulator]
# Without a name it only builds.
set -eu
. "$(dirname "$0")/../target.sh"
. "$(dirname "$0")/../emulator.sh"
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
emulator "$1" "$out/libhylo.so" "$out/hylo.jar" "$out/pointers"
echo "== in a Java process"
$adb shell "CLASSPATH=$folder/hylo.jar app_process $folder Hylo $folder/libhylo.so" || echo "exit $?"
echo "== pointers"
$adb shell "cd $folder && ./pointers $folder/pointers" || echo "exit $?"
