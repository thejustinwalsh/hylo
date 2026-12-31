#!/bin/sh
# apk.sh <name> [folder]: packs what app.sh android <name> made,
# and the folder's files, into .reports/hermes-apis/android/<name>.apk. It has a
# test signature of its own, made here. HYLO_TAGS=1 leaves Android's marks on
# heap addresses until hylo_start turns them off, for pointers.ts.
# HYLO_APPS is the folder that app.sh wrote to. HYLO_TEST_LIBRARY is one more library to pack. HYLO_ID=1 gives the app an id of its own,
# so that phone.ts can keep several apps installed.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../../.." && pwd)
to="${HYLO_APPS:-$root/.reports/hermes-apis}/android"
gpu="$root/.reports/gpu/android"
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
tools="$sdk/build-tools/36.0.0"
platform="$sdk/platforms/android-36/android.jar"
export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
export PATH="$JAVA_HOME/bin:$PATH"
apk="$to/apk/$1"
libraries="$apk/lib/arm64-v8a"
mkdir -p "$apk/assets" "$libraries"
"$here/../android/compile.sh" "${HERMES:-$root/.reports/hermes-$(cut -c1-8 "$root/packages/bundler/native/hermes/revision")}/source" "$gpu/sdl/classes.jar" "$to/java" \
  "$here/android/TestActivity.java"
# Run on the host JVM. Keep the assertions out of the test application's DEX.
classes="$to/java/classes:$platform:$gpu/sdl/classes.jar"
javac --release 11 -cp "$classes" -d "$to/java/check" "$here/android/FirstPictureTest.java"
java -ea -cp "$classes:$to/java/check" dev.hylo.app.FirstPictureTest
cp "$to/java/classes.dex" "$apk/"
strip=$(ls -d "$sdk"/ndk/28.*/toolchains/llvm/prebuilt/*/bin/llvm-strip | head -1)
"$strip" -o "$libraries/libmain.so" "$to/lib$1.so"
one=${HYLO_ONE_WGPU-1}
for name in ${one:-blitz_dom} ${HYLO_RUST:-audio}; do
  # A library of an earlier build stays in the folder.
  # HYLO_RUST has the audio in libmain.so.
  [ "$name" != "${HYLO_RUST:-}" ] || { rm -f "$libraries/libhylo_audio.so"; continue; }
  [ "$name" != 1 ] || { rm -f "$libraries/libhylo_blitz_dom.so"; continue; }
  "$strip" -o "$libraries/libhylo_$name.so" "$root/.reports/blitz/android/libhylo_$name.so"
done
[ -z "${HYLO_TEST_LIBRARY:-}" ] || "$strip" -o "$libraries/$(basename "$HYLO_TEST_LIBRARY")" "$HYLO_TEST_LIBRARY"
"$strip" -o "$libraries/libSDL3.so" "$gpu/lib/libSDL3.so"
[ -z "${2:-}" ] || cp -R "$2/." "$apk/assets/"
# Without bytecode the program is in libmain.so.
if [ -f "$to/$1.hbc" ]; then cp "$to/$1.hbc" "$apk/assets/app.hbc"; fi
manifest="$apk/AndroidManifest.xml"
tags=false
[ -z "${HYLO_TAGS:-}" ] || tags=true
sed "s/PointerTagging=\"false\"/PointerTagging=\"$tags\"/" "$here/android/AndroidManifest.xml" >"$manifest"
"$tools/aapt2" link -0 hbc ${HYLO_ID:+--rename-manifest-package "dev.hylo.hermes.test.$(echo "$1" | tr -c 'a-z0-9\n' _)"} --manifest "$manifest" -I "$platform" -A "$apk/assets" -o "$apk/base.apk"
(cd "$apk" && zip -q base.apk classes.dex && zip -q -0 base.apk lib/arm64-v8a/*)
"$tools/zipalign" -f -P 16 4 "$apk/base.apk" "$apk/aligned.apk"
key="$root/.reports/hermes-apis/android/test.keystore"
[ -f "$key" ] || keytool -genkeypair -keystore "$key" -storepass android -keypass android -alias test \
  -dname CN=Test -keyalg RSA -validity 10000 2>/dev/null
"$tools/apksigner" sign --ks "$key" --ks-pass pass:android --out "$to/$1.apk" "$apk/aligned.apk" 2>/dev/null
ls -l "$to/$1.apk" | awk '{ printf "%s.apk: %.1f MB\n", "'"$1"'", $5 / 1e6 }'
