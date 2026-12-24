#!/bin/sh
# B: the program of A in an iOS Simulator app.
set -eu
. "$(dirname "$0")/../target.sh"
. "$(dirname "$0")/../app.sh"
. "$(dirname "$0")/../simulator.sh"
out="$root/.reports/experiments/ffi-ios-sim"
"$hermes_folder/experiments/ffi/build.sh" ios-sim "$out"
app "$out/HyloHermes.app" "$out/ffi"
# An ad-hoc signature, which needs no certificate.
codesign -f -s - "$out/HyloHermes.app" 2>/dev/null
simulator "$out/HyloHermes.app" dev.hylo.hermes.experiment "from another thread"
