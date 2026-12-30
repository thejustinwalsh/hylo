#!/bin/bash
set -eu
stage=$(cd "$(dirname "$0")" && pwd)
root=$(cd "${HYLO_ROOT:?Set HYLO_ROOT to a Hylo checkout}" && pwd)
HERMES=$(cd "${HERMES:?Set HERMES to a stamped macOS engine}" && pwd)
export HERMES
export HYLO_VECTOR_TYPESCRIPT="$root/node_modules/typescript/lib/typescript.js"
recipe="$root/packages/bundler/native/hermes/experiments/target.sh"
sed 's|^root=.*|root="$root"|;s|^export TMPDIR=.*|export TMPDIR="$stage/tmp"|' "$recipe" > "$stage/target.sh"
. "$stage/target.sh"
. "$hermes_folder/engine-stamp.sh"
engine_matches "$HERMES" macos
target macos
node "$stage/lower.mjs" "$stage/input.js.txt" "$stage/check.js" > "$stage/app.js"
for mode in scalar vector; do
  case "$mode" in
    scalar) vector_flags=(-fno-vectorize -fno-slp-vectorize) ;;
    vector) vector_flags=(-fvectorize -fslp-vectorize) ;;
  esac
  $cc -O3 -fno-fast-math -ffp-contract=off -fno-strict-aliasing "${vector_flags[@]}" \
    -Wall -Wextra -Werror -DMODE="$mode" -Rpass=loop-vectorize -Rpass-missed=loop-vectorize \
    -c "$stage/kernels.c" -o "$stage/$mode.o" 2> "$stage/$mode-remarks.log"
  $cc -O3 -fno-fast-math -ffp-contract=off -fno-strict-aliasing "${vector_flags[@]}" \
    -DMODE="$mode" -S -emit-llvm "$stage/kernels.c" -o "$stage/$mode.ll"
  xcrun llvm-objdump --disassemble "$stage/$mode.o" > "$stage/$mode.asm"
done
host="$root/packages/host/runtime/hermes"
$cxx $cflags -std=c++17 -fno-rtti -I"$host" -c "$host/vm.cpp" -o "$stage/vm.o"
$cxx $cflags -std=c++17 -fno-rtti -c "$stage/bridge.cpp" -o "$stage/bridge.o"
unit app "$stage/app.js" "$stage"
$cc $cflags -fno-strict-aliasing -c "$stage/app.c" -o "$stage/app.o"
runner "$stage" probe 'U(app)' install_array_vector "$stage/app.o" "$stage/bridge.o" "$stage/vm.o" "$stage/scalar.o" "$stage/vector.o"

fast="$host/fast"
$cxx $cflags -std=c++17 -fno-rtti -DHYLO_EXISTING_FAST -c "$stage/bridge.cpp" -o "$stage/bridge-fast.o"
$cxx $cflags -std=c++17 -fno-rtti -c "$fast/fast.cpp" -o "$stage/fast.o"
$cc $cflags -fno-strict-aliasing -fno-builtin -include "$fast/fast.h" -c "$stage/app.c" -o "$stage/app-fast.o"
runner "$stage" probe-fast 'U(app)' install_array_vector "$stage/app-fast.o" "$stage/bridge-fast.o" "$stage/vm.o" "$stage/fast.o" "$stage/scalar.o" "$stage/vector.o"
