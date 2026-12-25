#!/bin/sh
# ios.sh <name>: puts what app.sh made for ios-sim into <name>.app, with the test's
# signature and an id of its own, dev.hylo.hermes.test.<name>, and installs it in the
# simulator that HYLO_SIMULATOR names, which must run already.
# ios.sh <name> <text to wait for> [screenshot]: also starts it and prints what it printed.
# HYLO_FILES_FROM is a folder whose files go into the app. HYLO_ENV has environment
# variables: NAME=value,NAME=value. With HYLO_STAY=1 the app stays open. With HYLO_KEEP=1
# it is not installed again, which keeps its data.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
: "${HYLO_SIMULATOR:?the id of a simulator that runs}"
. "$root/packages/bundler/native/hermes/experiments/app.sh"
to="${HYLO_APPS:-$root/.reports/hermes-apis}/ios-sim"
folder="$to/$1.app"
id="dev.hylo.hermes.test.$(printf %s "$1" | tr -c 'a-zA-Z0-9' -)"
if [ -z "${HYLO_KEEP:-}" ]; then
  if [ -d "$folder" ]; then mv "$folder" "$to/$1.app.old$$"; fi
  app "$folder" "$to/$1"
  plutil -replace CFBundleIdentifier -string "$id" "$folder/Info.plist"
  [ ! -f "$to/$1.hbc" ] || cp "$to/$1.hbc" "$folder/app.hbc"
  [ -z "${HYLO_FILES_FROM:-}" ] || cp -R "$HYLO_FILES_FROM/." "$folder/"
  # Nothing but the system may be loaded.
  if otool -L "$folder/HyloHermes" | tail -n +2 | grep -v "^	/System/Library/\|^	/usr/lib/"; then
    echo "FAILED: the program needs a library that is not the system's"
    exit 1
  fi
  codesign -f -s - "$folder" 2>/dev/null
  xcrun simctl terminate "$HYLO_SIMULATOR" "$id" >/dev/null 2>&1 || true
  xcrun simctl uninstall "$HYLO_SIMULATOR" "$id" >/dev/null 2>&1 || true
  xcrun simctl install "$HYLO_SIMULATOR" "$folder"
fi
[ -n "${2:-}" ] || exit 0
console="$to/$1.txt"
: >"$console"
old=$IFS
IFS=,
for each in ${HYLO_ENV:-}; do export "SIMCTL_CHILD_$each"; done
IFS=$old
xcrun simctl launch --terminate-running-process "--stdout=$console" "--stderr=$console" "$HYLO_SIMULATOR" "$id" >/dev/null
waited=0
until grep -qE "$2" "$console"; do
  sleep 1
  waited=$((waited + 1))
  [ $waited -lt "${HYLO_WAIT:-45}" ] || { echo "no \"$2\" after $waited s"; break; }
done
[ -z "${3:-}" ] || xcrun simctl io "$HYLO_SIMULATOR" screenshot "$3" >/dev/null 2>&1
[ -n "${HYLO_STAY:-}" ] || xcrun simctl terminate "$HYLO_SIMULATOR" "$id" >/dev/null 2>&1 || true
[ -n "${HYLO_STAY:-}" ] || cat "$console"
