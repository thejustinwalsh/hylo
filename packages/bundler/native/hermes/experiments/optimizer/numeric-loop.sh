#!/bin/sh
# HERMES=/path/to/existing/macos-engine bash packages/bundler/native/hermes/experiments/optimizer/numeric-loop.sh
# The cached toolchain and repository dependencies must already be installed.
set -eu
: "${HERMES:?Point HERMES at the built macOS Hermes engine from toolchain.sh}"
. "$(dirname "$0")/../target.sh"
here="$hermes_folder/experiments/optimizer"
out="$root/.reports/experiments/numeric-loop"
bun="${HYLO_BUN:-bun}"
target macos
mkdir -p "$out"
"$bun" "$here/numeric-loop-build.ts" "$out"
for name in baseline versioned; do
  unit "$name" "$out/$name.js" "$out"
  $cc $cflags -fno-strict-aliasing -c "$out/$name.c" -o "$out/$name.o"
  runner "$out" "$name" "U($name)" "" "$out/$name.o"
  node "$out/$name.js" >"$out/node-$name.jsonl"
  "$bun" "$out/$name.js" >"$out/bun-$name.jsonl"
  "$out/$name" >"$out/shermes-$name.jsonl"
done
node --input-type=module - "$out" <<'JS'
import { readFileSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2];
const read = (name) => readFileSync(join(out, name), "utf8");
const kernel = (name) => read(name + ".c").match(/_\d+_kernel\(SHRuntime \*shr\) \{[\s\S]+?\n\}/)?.[0];
const baseline = kernel("baseline");
const versioned = kernel("versioned");
if (!baseline || !versioned ||
    !baseline.includes("_sh_ljs_mul_rjs_inline") ||
    !versioned.includes("_sh_ljs_mul_rjs_inline") ||
    !/_sh_ljs_get_double\([^)]*\) \* _sh_ljs_get_double/.test(versioned)) {
  throw new Error("Expected boxed arithmetic in baseline/fallback and direct double arithmetic in fast loop");
}
for (const runtime of ["shermes", "node", "bun"]) {
  for (const name of ["baseline", "versioned"]) {
    const samples = read(runtime + "-" + name + ".jsonl").trim().split("\n").map((line) => JSON.parse(line));
    if (samples.length !== 9 || samples.some(({ checksum }) => checksum !== 342084827.984375))
      throw new Error("Unexpected checksum or sample count");
    const times = samples.map(({ ms }) => ms).sort((a, b) => a - b);
    console.log(runtime, name, times[4].toFixed(3) + " ms", "checksum " + samples[0].checksum);
  }
}
JS
