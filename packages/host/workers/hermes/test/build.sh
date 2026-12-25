#!/bin/bash
# build.sh macos|ios-sim|android <name> <page.ts> <worker.ts>...: a program with workers in
# .reports/hermes-workers/<name>, for macOS <name>/run. A worker's name is its file's.
# runtime/hermes/test/app.sh says what it needs, and HYLO_WASM and HYLO_ONE_WGPU.
# HYLO_BUNDLE has more arguments for bundle.ts.
# WORKERS=bytecode compiles the workers to bytecode in place of machine code.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
runtime="$root/packages/host/runtime/hermes"
workers="$root/packages/host/workers/hermes"
target=$1 name=$2 page=$3
shift 3
out="$root/.reports/hermes-workers/$name"
mkdir -p "$out"
"${HYLO_BUN:-$root/.reports/hermes-apis/bun}" "$runtime/bundle.ts" "$page" "$out/page.js" \
  "wgpu-bun=${HYLO_WGPU_BUN:?the folder of wgpu-bun 29.1.0}" "/platform.ts=$workers/platform.ts" ${HYLO_BUNDLE:-}
files=
for worker in "$@"; do
  files="$files $(cd "$(dirname "$worker")" && pwd)/$(basename "$worker")"
done
bytecode=
[ "${WORKERS:-static}" != bytecode ] || bytecode=1
HYLO_APPS="$out" HYLO_WORKERS="$files" HYLO_WORKERS_BYTECODE=$bytecode HYLO_TEST_FLAGS="${HYLO_TEST_FLAGS:--DHYLO_MEASURE}" \
  "$runtime/test/app.sh" "$target" "$name" "$out/page.js"
[ "$target" != macos ] || ln -sf "macos/$name" "$out/run"
