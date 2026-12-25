#!/bin/sh
# compile.sh <Hermes source> <SDL's classes.jar> <new folder> [more .java files]: compiles the Java
# code of an app, with Hermes' own classes for Intl (MIT), and puts classes.dex in the folder.
# JAVA_HOME names the JDK.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
intl="$1/lib/Platform/Intl/java/com/facebook/hermes/intl" sdl=$2 to=$3
shift 3
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
platform="$sdk/platforms/android-36/android.jar"
export PATH="$JAVA_HOME/bin:$PATH"
rm -rf "$to/classes"
mkdir -p "$to/classes"
javac -nowarn -Xlint:-options -source 11 -target 11 -cp "$platform:$sdl" -d "$to/classes" \
  "$here"/*.java "$here"/annotations/*.java "$intl"/*.java "$@" 2>"$to/javac.log" ||
  { cat "$to/javac.log" >&2; exit 1; }
rm -r "$to/classes/androidx" "$to/classes/com/facebook/proguard"
find "$to/classes" -name '*.class' >"$to/classes.list"
"$sdk/build-tools/36.0.0/d8" --release --min-api 26 --lib "$platform" --output "$to" "$sdl" "@$to/classes.list"
