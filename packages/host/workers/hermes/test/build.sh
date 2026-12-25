#!/bin/bash
# build.sh macos <name> <page.ts> <worker.ts>...: a program with workers, without a window, in
# .reports/hermes-workers/<name>. A worker's name is its file's. It needs the branch with
# runtime/hermes, and HERMES, a folder of build-engine.sh from an engine with JSI_UNSTABLE.
# HYLO_WASM has WebAssembly files, one on each line, that become machine code.
# BUNDLE has more arguments for bundle.ts.
# WORKERS=bytecode compiles the workers to bytecode in place of machine code.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
runtime="$root/packages/host/runtime/hermes"
workers="$root/packages/host/workers/hermes"
bun=${HYLO_BUN:?a Bun 1.5}
. "$runtime/test/target.sh"
target "$1"
target_system "$1"
name=$2 page=$3
shift 3
out="$root/.reports/hermes-workers/$name"
vendor="$root/.reports/hermes-apis/vendor"
mkdir -p "$out"
"$runtime/vendor.sh"
python3 -I "$workers/patch-native.py" "$runtime/native.cpp" "$out/native-with-workers.cpp"
flags="$cflags -I$out -I$workers -I$runtime -I$vendor -DADA_INCLUDE_URL_PATTERN=0 -DHYLO_MEASURE"

"$bun" "$runtime/bundle.ts" "$page" "$out/page.js" "/platform.ts=$workers/platform.ts" ${BUNDLE:-}
unit page "$out/page.js" "$out"
$cc $flags -fno-strict-aliasing -c "$out/page.c" -o "$out/page.o"
objects="$out/page.o"
declare= table=
number=0
for worker in "$@"; do
  file=$(basename "$worker" .ts)
  printf 'import "%s/ready.ts";\nimport "%s";\n' "$workers" "$(cd "$(dirname "$worker")" && pwd)/$file.ts" >"$out/$file-entry.ts"
  "$bun" "$runtime/bundle.ts" "$out/$file-entry.ts" "$out/$file.js" \
    "/platform.ts=$workers/platform.ts" "/report.ts=$workers/report.ts" ${BUNDLE:-}
  # The bundle is an async function. Messages start when it is done.
  sed -i.bak '$ s/^})();$/})().then(() => hyloWorkerReady(), hyloWorkerReady);/' "$out/$file.js"
  if [ "${WORKERS:-static}" = bytecode ]; then
    "$h/host/hermesc" -w -O -Xes6-block-scoping -emit-async-break-check -emit-binary -out "$out/$file.hbc" "$out/$file.js"
    rm -f "$out/$file" && ln -s "$file.hbc" "$out/$file"
  else
    unit "worker$number" "$out/$file.js" "$out"
    awk -f "$workers/polls.awk" "$out/worker$number.c" >"$out/worker$number-polls.c"
    $cc $flags -fno-strict-aliasing -c "$out/worker$number-polls.c" -o "$out/worker$number.o"
    objects="$objects $out/worker$number.o"
    declare="$declare SHUnit *sh_export_worker$number(void);"
    table="$table {\"$file\", sh_export_worker$number},"
  fi
  number=$((number + 1))
done
# As in runtime/hermes/test/app.sh.
while read -r file; do
  [ -n "$file" ] || continue
  unitname=wasm_$("$bun" -e 'let h = 0xcbf29ce484222325n;
    for (const b of require("fs").readFileSync(process.argv[1])) h = ((h ^ BigInt(b)) * 0x100000001b3n) & (2n ** 64n - 1n);
    console.log(h.toString(16).padStart(16, "0"))' "$file")
  "$h/host/shermes" -w -O -wasm -emit-c "-exported-unit=$unitname" "$file" -o "$out/$unitname.c"
  $cc $flags -fno-strict-aliasing -c "$out/$unitname.c" -o "$out/$unitname.o"
  objects="$objects $out/$unitname.o"
done <<<"${HYLO_WASM:-}"
cat >"$out/table.cpp" <<END
#include "native.h"
extern "C" { $declare }
struct HyloWorkerUnit { const char *name; HyloUnit unit; };
extern "C" const HyloWorkerUnit hylo_worker_units[] = {$table {nullptr, nullptr}};
END
$cc $flags '-DUNITS=U(page)' -c "$runtime/main.c" -o "$out/main.o"
$cc $flags -c "$runtime/image.c" -o "$out/image.o"
$cxx $flags -std=c++20 -c "$out/table.cpp" -o "$out/table.o"
$cxx $flags -std=c++20 -fno-rtti -c "$runtime/vm.cpp" -o "$out/vm.o"
$cxx $flags -std=c++20 -c "$workers/workers.cpp" -o "$out/workers.o"
$cxx $flags -std=c++20 -c "$runtime/system-$system.cpp" -o "$out/system.o"
[ -f "$out/ada.o" ] || $cxx $flags -std=c++20 -c "$vendor/ada.cpp" -o "$out/ada.o"
$cxx $objects "$out"/{main,image,table,vm,workers,system,ada}.o "$library" $link -o "$out/run"
