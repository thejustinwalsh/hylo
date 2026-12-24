#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bun="$PWD/node_modules/@oven/bun-darwin-aarch64/bin/bun"
expected="$(node audio/offline.ts)"
actual="$("$bun" audio/offline.ts)"
[[ "$expected" == "$actual" ]] || { echo "Bun audio sample differs from Node" >&2; exit 1; }
./run.sh --audio --frames=180
./run.sh --audio-context
./build-executable.sh aot audio
output="$PWD/.reports/standalone-aot-audio"
run="$(mktemp -d)"
trap 'rm -rf "$run"' EXIT
cp -R "$output/." "$run/"
mkdir -p "$run/work"
(cd "$run/work" && env -u WGPU_NATIVE_LIB -u WGPU_BUN_SHIM_LIB -u WGPU_BUN_IMPL \
  "$run/hylo-three" --frames=180)
node - "$expected" "$run/work/.reports/audio-scene.json" <<'JS'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const expected = JSON.parse(process.argv[2]);
const result = JSON.parse(fs.readFileSync(process.argv[3]));
assert.equal(result.standalone, true);
assert.equal(result.presented, 180);
assert.equal(result.audio.state, 'running');
assert.equal(result.audio.sourcePlaying, true);
assert.ok(result.audio.elapsedSeconds > 0);
assert.deepEqual(result.audio.offline, expected);
assert.equal(result.resources.liveFrames, 0);
assert.deepEqual(result.errors, []);
console.log('Native audio output context and GPU presentation passed; offline DSP matched Node.');
JS
cp "$run/work/.reports/"* "$output/"
