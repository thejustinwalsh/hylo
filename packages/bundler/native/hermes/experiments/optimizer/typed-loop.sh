#!/bin/sh
# HERMES=/path/to/macos-engine bash packages/bundler/native/hermes/experiments/optimizer/typed-loop.sh
set -eu
: "${HERMES:?Point HERMES at a macOS engine built by toolchain.sh}"
. "$(dirname "$0")/../target.sh"
target macos
out="$root/.reports/experiments/typed-loop"
mkdir -p "$out"
cd "$root"
node --input-type=module - "$out" <<'JS'
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {hylo} from './packages/plugin-vite/src/index.ts';
import {targetPasses} from './packages/core/src/index.ts';

const out = process.argv[2];
const source = `
export function kernel(n: number, x: number, sum: number): number {
  for (let i = 0; i < n; ++i) sum += i * x + i * x * x + 7;
  return sum;
}
function run(fn: any): number {
  let total = 0;
  for (let j = 0; j < 5000; ++j)
    total += fn(4096 + j % 8, -1.25 + (j % 16) / 8, j / 16);
  return total;
}
for (let i = -1; i < 9; ++i) {
  const start = Date.now();
  const result = run(kernel);
  if (i >= 0) print(Date.now() - start, result);
}`;
// Check the same path from plain JS, with no declared types or module export.
const js = `
/** @hyloTyped */
function local(n, x) {
  const y = x * x;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += y;
  return sum;
}
print(local(3, 2), local(2, "4"), local(1, -3));
`;
let inferred;
const probe = hylo({passes: [], onTypedScript: code => inferred = code});
const page = probe.transform(js, join(out, 'local.js'));
if (!inferred?.includes('const y: number')) throw Error("Missing JS specialization");
writeFileSync(join(out, 'local.js'), page.code);
writeFileSync(join(out, 'inferred.ts'), inferred);

let unit;
for (const mode of ['plain','page']) {
  const plugin = hylo({
    passes: targetPasses['hermes-static'].passes,
    onTypedScript: mode === 'page' ? code => unit = code : undefined,
  });
  const result = plugin.transform(source, join(out, 'loop.hermes.ts'));
  writeFileSync(join(out, mode+'.js'), '"use strict";\n'+result.code.replace('export function kernel','function kernel'));
}
if (!unit?.includes('let i: number')) throw Error("Missing typed loop");
writeFileSync(join(out, 'math.ts'), unit);
JS
unit plain "$out/plain.js" "$out"
unit page "$out/page.js" "$out"
# 859a8cef parses the typed prelude only with its default Flow parser.
parser=-parse-ts
case "$(git -C "$h/source" rev-parse HEAD 2>/dev/null || true)" in 859a8cef*) parser= ;; esac
unit local "$out/local.js" "$out"
unit inferred "$out/inferred.ts" "$out" -typed $parser
unit math "$out/math.ts" "$out" -typed $parser
for part in plain page math local inferred; do
  $cc $cflags -fno-strict-aliasing -fno-builtin -c "$out/$part.c" -o "$out/$part.o"
done
runner "$out" check 'U(inferred) U(local)' "" "$out/inferred.o" "$out/local.o"
[ "$("$out/check")" = '12 32 9' ] || { echo "JS specialization or fallback failed" >&2; exit 1; }
runner "$out" ordinary 'U(plain)' "" "$out/plain.o"
runner "$out" typed 'U(math) U(page)' "" "$out/page.o" "$out/math.o"
node --input-type=module - "$out" <<'JS'
import {execFileSync} from "node:child_process";
import {join} from "node:path";
const times = {ordinary: [], typed: []};
const median = xs => {
  const sorted = xs.slice().sort((a,b)=>a-b);
  return (sorted[Math.floor((xs.length-1)/2)] + sorted[Math.floor(xs.length/2)])/2;
};
for (let i=0; i<6; ++i) {
  for (const mode of i%2 ? ["typed","ordinary"] : ["ordinary","typed"]) {
    const rows = execFileSync(join(process.argv[2], mode), {encoding:'utf8'}).trim().split("\n");
    const samples = rows.map(line => line.split(" ").map(Number));
    if (rows.length !== 9 || samples.some(([ms, total])=>!Number.isFinite(ms) || total !== 5059089332.78125))
      throw Error("Unexpected sample count or checksum: " + rows.join("\n"));
    times[mode].push(median(samples.map(([ms])=>ms)));
  }
}
for (const [mode, samples] of Object.entries(times)) console.log(mode, median(samples), "ms", samples);
JS
