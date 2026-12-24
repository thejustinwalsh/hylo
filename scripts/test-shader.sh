#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v spirv-val >/dev/null; then
  echo 'SKIP spirv-val validation (checking SPIR-V magic and word alignment only)'
fi
# Run script-style checks in isolated processes. TSL tracks graph state per module.
for test in native/shader/{cachekey-invariance,capture/capture-graph,compile,fanout}.test.ts \
            native/shader/runtime/{manifest,intercept,graphkey-primary,devices}.test.ts \
            native/shader/emit/{materialize,lower-*}.test.ts \
            native/shader/wgsl/{msl,verify}.test.ts; do
  bun "$test"
done
bun test native/shader/bake*.test.ts native/shader/runtime/manifest.property.test.ts
if command -v spirv-cross >/dev/null; then
  for test in native/shader/runtime/build-shaders.test.ts native/shader/coverage/*.test.ts \
              native/shader/emit/{compose,verify-isolated}.test.ts; do
    bun "$test"
  done
else
  echo 'SKIP cross-compilation, coverage round trips and multi-target manifests (spirv-cross not installed)'
fi
