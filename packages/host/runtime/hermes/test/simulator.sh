#!/bin/sh
# simulator.sh <name> <text to wait for> <screenshot>: runs what app.sh ios-sim
# <name> made, in an iPhone simulator of its own and without a window.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
experiments="$root/packages/bundler/native/hermes/experiments"
. "$experiments/app.sh"
. "$experiments/simulator.sh"
to="$root/.reports/hermes-apis/ios-sim"
folder="$to/$1.app"
app "$folder" "$to/$1"
mkdir -p "$folder/Frameworks"
cp -R "$root/.reports/gpu/ios-sim/SDL3.framework" "$folder/Frameworks/"
codesign -f -s - "$folder/Frameworks/SDL3.framework" 2>/dev/null
codesign -f -s - "$folder" 2>/dev/null
simulator "$folder" dev.hylo.hermes.experiment "$2" "$3"
