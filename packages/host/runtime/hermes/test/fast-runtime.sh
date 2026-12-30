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
  function numericNames(target) {
    return [target["-0"], target["1.5"], target.NaN, target.Infinity, target["01"], target[0], target[1]];
  }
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
  const frozenDense = Object.freeze([value]);
  try { frozenDense[0] = 0; } catch (error) { result.push(error.name); }
  try { set(frozenDense, 0, 0); } catch (error) { result.push(error.name); }
  result.push(index(frozenDense, 0));
  // Alternate inherited and own reads at one site. Change the holder,
  // shadow the property, then replace the data slot with an accessor.
  function lookup(target) { return target.item; }
  const base = { item: value };
  const inherited = Object.create(base);
  const own = { other: 0, item: 12 };
  for (let i = 0; i < 8; ++i) result.push(lookup(inherited), lookup(own), lookup(inherited));
  base.item = 13;
  result.push(lookup(inherited));
  Object.setPrototypeOf(inherited, { item: 14 });
  result.push(lookup(inherited));
  inherited.item = 15;
  result.push(lookup(inherited));
  delete inherited.item;
  result.push(lookup(inherited));
  Object.defineProperty(Object.getPrototypeOf(inherited), "item", { get() { return this === inherited ? 16 : 0; } });
  result.push(lookup(inherited));
  const trap = Object.create(new Proxy(base, { get() { return 17; } }));
  result.push(lookup(trap), lookup(own), lookup(trap));
  // A dictionary receiver can keep its class when its prototype changes.
  // Warm both an inherited value and a negative lookup at the same sites.
  const wide = Object.create({ initial: 1 });
  for (let i = 0; i < 100; ++i) wide["key" + i] = i;
  function sample(target) { result.push(target.initial, target.later); }
  for (let i = 0; i < 8; ++i) sample(wide);
  Object.setPrototypeOf(wide, { initial: 2, later: 3 });
  sample(wide);
  Object.setPrototypeOf(wide, null);
  sample(wide);
  wide.initial = value;
  sample(wide);
  // In the forced-collision build, the second lookup displaces the first
  // dictionary guard. Adding a nearer property keeps the dictionary class.
  const older = Object.create({ item: value + 1 });
  const newer = Object.create({ item: value + 2 });
  for (let i = 0; i < 100; ++i) older["a" + i] = newer["b" + i] = i;
  const first = Object.create(older), second = Object.create(newer);
  const pair = [lookup(first), lookup(second), lookup(first), lookup(second)];
  older.item = value + 3;
  pair.push(lookup(first), lookup(second));
  Object.defineProperty(newer, "item", { get() { return this === second ? value + 4 : -1; } });
  pair.push(lookup(second), lookup(first));
  result.push(pair);
  // A large property slot or receiver count must never wrap in a packed entry.
  const many = { first: -1 };
  for (let i = 1; i <= 16384; ++i) many["field" + i] = i;
  many.item = value + 5;
  const outside = Object.create(Object.create(many));
  for (let i = 0; i < 3; ++i) result.push(lookup(many), lookup(outside));
  const sparse = [value, 2, 3];
  const far = 1 << 20;
  result.push(index(sparse, 0), index(sparse, far));
  set(sparse, far, 4);
  set(sparse, 0, 5);
  Object.defineProperty(sparse, "1", { get() { return this[0] + 6; } });
  result.push(sparse.length, index(sparse, 0), index(sparse, 1), sparse[1], index(sparse, far));
  Object.freeze(sparse);
  try { set(sparse, far, 0); } catch (error) { result.push(error.name); }
  result.push(index(sparse, far));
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

    const parent = { "-0": 16, "-1": 17, "1.5": 18, NaN: 19, Infinity: 20, "01": 21, "1e0": 22, 0: 23, 1: 24 };
    Object.setPrototypeOf(part, parent);
    const child = Object.create(part);
    const keys = ["-0", "-1", "1.5", "NaN", "Infinity", "01", "1e0", "4294967295", 0, 1];
    for (const target of [parent, part, child, proxy, parent, part, child, proxy]) {
      result.push(numericNames(target), keys.map(key => String(index(target, key))));
    }
    parent["-0"] = 25;
    parent["01"] = 26;
    for (const target of [part, child]) {
      for (const key of [0, "-0", "1.5", "01"]) {
        const input = { valueOf() { conversions++; throw new Error("conversion"); } };
        try { set(target, key, input); } catch (error) { result.push(error.name, error.message); }
        result.push(conversions, String(index(target, key)));
      }
      result.push(numericNames(target));
    }
    HermesInternal.detachArrayBuffer(buffer);
    result.push(numericNames(part), numericNames(child), index(proxy, 1));
    try {
      set(part, 0, { valueOf() { conversions++; return 27; } });
    } catch (error) { result.push(error.name, error.message); }
    result.push(conversions, String(index(part, 0)));
  }
  return JSON.stringify(result);
};
JS
cat "$here/test/float-kernels.js" >>"$out/probe.js"
for name in reference fast; do unit "$name" "$out/probe.js" "$out"; done
$cc $cflags -fno-strict-aliasing -c "$out/reference.c" -o "$out/reference.o"
$cc $cflags -fno-strict-aliasing -include "$here/fast/fast.h" -c "$out/fast.c" -o "$out/fast.o"
$cxx $cflags -std=c++17 -fno-fast-math -ffp-contract=off "$here/test/fast-runtime.cpp" "$here/fast/fast.cpp" \
  "$out/reference.o" "$out/fast.o" "$library" $link -o "$out/fast-runtime"
"$out/fast-runtime"
echo "Fast-path parity across garbage collection, parallel runtimes and runtime replacement"
$cxx $cflags -std=c++17 -fno-fast-math -ffp-contract=off -DHYLO_TEST_FAST_CACHE_COLLISION "$here/test/fast-runtime.cpp" "$here/fast/fast.cpp" \
  "$out/reference.o" "$out/fast.o" "$library" $link -o "$out/fast-runtime-collision"
"$out/fast-runtime-collision"
echo "Fast-path parity across cache collisions, fallback and slot reuse"
