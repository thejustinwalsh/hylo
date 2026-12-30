#!/bin/bash
# Run the writer, malformed packet checks and an offscreen Metal comparison.
set -euo pipefail
cd "$(dirname "$0")"
out="$PWD/../.reports/packets"
native="$PWD/../node_modules/@wgpu-bun/darwin-arm64"
export HYLO_NATIVE_LIB="${HYLO_NATIVE_LIB:-$native/lib}"
mkdir -p "$out"
../../../../node_modules/.bin/tsc -p tsconfig.json
PACKET_FIXTURE="$out/example.bin" bun test ./writer.test.ts
flags=(-std=c11 -Wall -Wextra -Werror -I"$native/include")
clang "${flags[@]}" -fsanitize=address,undefined parity.c -o "$out/parity"
"$out/parity" <"$out/example.bin"
clang "${flags[@]}" -DHYLO_GPU_PACKETS -O3 -dynamiclib metal.c -o "$out/metal.dylib" -L"$HYLO_NATIVE_LIB" -lwgpu_native -Wl,-rpath,"$HYLO_NATIVE_LIB"
bun metal.ts
bun hermes.ts
