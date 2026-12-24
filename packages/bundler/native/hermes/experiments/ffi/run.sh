#!/bin/sh
# A: TypeScript that calls C through Static Hermes, on macOS.
set -eu
. "$(dirname "$0")/../target.sh"
here="$hermes_folder/experiments/ffi"
out="$root/.reports/experiments/ffi"
"$here/build.sh" macos "$out"
"$out/ffi"
