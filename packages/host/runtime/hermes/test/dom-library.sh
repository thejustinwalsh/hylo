#!/bin/sh
# dom-library.sh macos|ios-sim|android: builds the library of the HTML layer for
# a target into .reports/blitz/<target>.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
here="$root/packages/host/runtime/hermes"
. "$here/test/target.sh"
. "$here/test/cargo.sh"
bash "$root/packages/host/blitz-dom/patch-crates.sh"
rust_library "$1" "$root/packages/host/blitz-dom" hylo_blitz_dom
