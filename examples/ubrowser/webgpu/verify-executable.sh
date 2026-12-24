#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
for mode in aot jit; do
  ./build-executable.sh "$mode"
  output="$PWD/.reports/standalone-$mode"
  run="$(mktemp -d)"
  trap 'rm -rf "$run"' EXIT
  cp -R "$output/." "$run/"
  mkdir -p "$run/work"
  # The copied executable runs without a source checkout, Bun command or npm modules
  # in its working directory. Libraries come from its own adjacent lib directory.
  (cd "$run/work" && env -u WGPU_NATIVE_LIB -u WGPU_BUN_SHIM_LIB -u WGPU_BUN_IMPL \
    "$run/hylo-three" --frames=360)
  cp "$run/work/.reports/"* "$output/"
  rm -rf "$run"
  trap - EXIT
done
node - <<'JS'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = mode => JSON.parse(fs.readFileSync(`.reports/standalone-${mode}/result.json`));
const aot = read('aot');
const jit = read('jit');
for (const result of [aot, jit]) {
  assert.equal(result.standalone, true);
  assert.equal(result.presented, 360);
  assert.equal(result.surfaceResources.liveFrames, 0);
  assert.deepEqual(result.errors, []);
}
assert.deepEqual(aot.pixels, jit.pixels);
assert.deepEqual(aot.surfaceResources, jit.surfaceResources);
console.log('AOT and JIT executables matched pixels and retired all surface resources.');
JS
