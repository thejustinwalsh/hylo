#!/bin/sh
# audio-library.sh macos|ios-sim|android: builds the library of audio/ for a target
# into .reports/blitz/<target>, beside the one of the HTML layer.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
here="$root/packages/host/runtime/hermes"
. "$here/test/target.sh"
. "$here/test/cargo.sh"
rust_library "$1" "$here/audio" hylo_audio
