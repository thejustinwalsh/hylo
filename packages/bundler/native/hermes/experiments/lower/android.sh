#!/bin/sh
# The frame of run.sh on an Android emulator: android.sh <match-3d> <emulator name>
set -eu
TARGET=android "$(dirname "$0")/run.sh" "$1" frame
. "$(dirname "$0")/../target.sh"
. "$(dirname "$0")/../emulator.sh"
target android
out="$root/.reports/experiments/lower/android"
for name in bytecode frame-plain frame-fast frame-lowered; do $strip "$out/$name"; done
emulator "$2" "$out/bytecode" "$out/frame.hbc" "$out/frame-plain" "$out/frame-fast" "$out/frame-lowered"
for run in 1 2 3; do
  for program in "bytecode $folder/frame.hbc" frame-plain frame-fast frame-lowered; do
    # Without a Java process, Hermes' finalizer thread stops the program after its last line.
    echo "${program%% *}: $($adb shell $folder/$program 2>/dev/null | head -1)"
  done
done
