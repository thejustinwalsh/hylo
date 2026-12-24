#!/bin/sh
# D: runs the app of build.sh in a simulator and takes a screenshot.
set -eu
. "$(dirname "$0")/../target.sh"
. "$(dirname "$0")/../simulator.sh"
"$hermes_folder/experiments/surface/build.sh"
out="$root/.reports/experiments/surface"
simulator "$out/HyloHermes.app" dev.hylo.hermes.experiment "60 frames" "$out/screen.png"
