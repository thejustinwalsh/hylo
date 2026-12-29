#!/bin/sh
# Build and compare the same Static Hermes unit with and without the fast paths.
set -eu
root=$(cd "$(dirname "$0")/../../../../.." && pwd)
. "$root/packages/host/runtime/hermes/test/target.sh"
target macos
here="$root/packages/host/runtime/hermes"
out=${HYLO_FAST_TEST_OUT:-$root/.reports/fast-runtime}
mkdir -p "$out"
cat >"$out/probe.js" <<'JS'
"use strict";
globalThis.probe = function (value) {
  let throws = false;
  const parent = { get entry() { if (throws) throw Error("getter"); return this.field; } };
  const object = Object.create(Object.create(parent));
  const values = [0, 0];
  object.field = value;
  function load(target) { return target.entry; }
  function absent(target) { return target.late; }
  function index(target, key) { return target[key]; }
  function set(target, key, value) { target[key] = value; }
  const result = [String(absent(object))];
  for (let i = 0; i < 64; i++) {
    object.field++;
    set(values, 0, load(object));
    result.push(index(values, 0));
  }
  parent.late = 7;
  result.push(absent(object));
  throws = true;
  try { result.push(load(object)); } catch (error) { result.push(error.message); }
  throws = false;
  Object.defineProperty(values, "0", { get() { return this[1] + 8; } });
  set(values, 1, value);
  result.push(index(values, "0"), index(values, 0), load(object));
  Object.freeze(values);
  try { set(values, 1, 0); } catch (error) { result.push(error.name); }
  for (const Type of [Float32Array, Float64Array]) {
    const buffer = new ArrayBuffer(4 * Type.BYTES_PER_ELEMENT);
    const whole = new Type(buffer);
    const part = new Type(buffer, Type.BYTES_PER_ELEMENT, 3);
    set(part, -0, -0);
    set(part, 1, 1 + 2 ** -24);
    set(part, 2, NaN);
    result.push(Object.is(index(whole, 1), -0), index(whole, 2), String(index(whole, 3)));
    result.push(Array.from(new Uint8Array(buffer)));
    let conversions = 0;
    set(part, 3, { valueOf() { conversions++; return 12; } });
    result.push(conversions, String(index(part, 3)), String(index(part, "-0")));
    const proxy = new Proxy(part, { get(target, key) { return key === "1" ? "trap" : target[key]; } });
    result.push(index(proxy, 1));
  }
  return JSON.stringify(result);
};
JS
for name in reference fast; do unit "$name" "$out/probe.js" "$out"; done
$cc $cflags -fno-strict-aliasing -c "$out/reference.c" -o "$out/reference.o"
$cc $cflags -fno-strict-aliasing -include "$here/fast/fast.h" -c "$out/fast.c" -o "$out/fast.o"
$cxx $cflags -std=c++17 "$here/test/fast-runtime.cpp" "$here/fast/fast.cpp" \
  "$out/reference.o" "$out/fast.o" "$library" $link -o "$out/fast-runtime"
"$out/fast-runtime"
echo "Fast-path parity across garbage collection, parallel runtimes and runtime replacement"
$cxx $cflags -std=c++17 -DHYLO_TEST_FAST_CACHE_COLLISION "$here/test/fast-runtime.cpp" "$here/fast/fast.cpp" \
  "$out/reference.o" "$out/fast.o" "$library" $link -o "$out/fast-runtime-collision"
"$out/fast-runtime-collision"
echo "Fast-path parity across cache collisions, fallback and slot reuse"
