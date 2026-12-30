// Appended to the generated unit; helpers are test-only.
function assert(ok, name) {
  if (!ok) throw new Error(name);
}
function bytes(view) {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}
function same(received, expected, where) {
  const a = bytes(received);
  const b = bytes(expected);
  assert(a.length === b.length, where + " length");
  for (let i = 0; i < a.length; i++) assert(a[i] === b[i], where + " byte " + i);
}
function seeded(ArrayKind, count, salt) {
  const array = new ArrayKind(count);
  for (let i = 0; i < count; i++) array[i] = (((i * 137 + salt) % 991) - 495) / 128;
  return array;
}
function aliasPair(ArrayKind, n, kind) {
  const arena = seeded(ArrayKind, n * 2 + 2, 13);
  const input = arena.subarray(1, n + 1);
  const out =
    kind === "in-place"
      ? arena.subarray(1, n + 1)
      : kind === "same-buffer"
        ? arena.subarray(n + 1, n * 2 + 1)
        : new ArrayKind(n);
  return [out, input];
}
function parity() {
  let cases = 0;
  for (let variant = 0; variant < 2; variant++) {
    const mask = maskEntries[variant];
    const affine = affineEntries[variant];
    for (const n of [1, 3, 4, 7, 15, 16, 63, 64, 65, 129, 1024]) {
      for (const alias of ["separate", "in-place", "same-buffer"]) {
        const expected32 = aliasPair(Float32Array, n, alias);
        const actual32 = aliasPair(Float32Array, n, alias);
        maskJS(...expected32, n, 0.25, 1 / 10, -0);
        assert(mask(...actual32, n, 0.25, 1 / 10, -0), "mask fast declined");
        same(actual32[0], expected32[0], "mask " + n + " " + alias);
        const expected64 = aliasPair(Float64Array, n, alias);
        const actual64 = aliasPair(Float64Array, n, alias);
        const add = seeded(Float64Array, n, 37);
        affineJS(...expected64, add, n, 1.0000000000000002);
        assert(affine(...actual64, add, n, 1.0000000000000002) === n, "affine fast declined");
        same(actual64[0], expected64[0], "affine " + n + " " + alias);
        cases += 2;
      }
    }

    const values32 = new Float32Array(67);
    const u32 = new Uint32Array(values32.buffer);
    const patterns = [
      0, 0x80000000, 0x7f800000, 0xff800000, 1, 0x80000001, 0x7fc02342, 0xffa00a00, 0x7f800001,
      0x3f800000,
    ];
    for (let i = 0; i < values32.length; i++) u32[i] = patterns[i % patterns.length];
    const expected32 = new Float32Array(values32.length);
    const actual32 = new Float32Array(values32.length);
    maskJS(expected32, values32, values32.length, -0, 2 ** -149, -0);
    assert(mask(actual32, values32, values32.length, -0, 2 ** -149, -0), "mask declined raw NaNs");
    same(actual32, expected32, "mask special numbers");
    cases++;

    const values64 = seeded(Float64Array, 196, 7);
    const view64 = new DataView(values64.buffer);
    view64.setUint32(131 * 8, 0x00000017, true);
    view64.setUint32(131 * 8 + 4, 0x7ff00000, true);
    values64[150] = Infinity;
    values64[151] = -0;
    values64[152] = Number.MIN_VALUE;
    const expected64 = values64.slice();
    const add64 = seeded(Float64Array, values64.length, 9);
    add64[150] = -Infinity;
    const actual64 = values64.slice();
    affineJS(expected64, expected64, add64, expected64.length, 2);
    const prefix = affine(actual64, actual64, add64, actual64.length, 2);
    assert(prefix === 128, "affine rejected at wrong tile");
    same(actual64.subarray(0, prefix), expected64.subarray(0, prefix), "valid affine prefix");
    same(actual64.subarray(prefix), values64.subarray(prefix), "invalid tile transactional");
    const candidate = values64.slice();
    loweredAffine(candidate, candidate, add64, candidate.length, 2, variant);
    same(candidate, expected64, "affine resumes in-place with NaN prefix");
    cases++;

    // Choose values where a fused product and sum would produce -2^-104.
    const rounding = new Float64Array(65).fill(1 + 2 ** -52);
    const offsets = new Float64Array(65).fill(-1);
    const roundOut = new Float64Array(65).fill(7);
    const roundWant = new Float64Array(65);
    affineJS(roundWant, rounding, offsets, 65, 1 - 2 ** -52);
    assert(affine(roundOut, rounding, offsets, 65, 1 - 2 ** -52) === 65, "rounding declined");
    assert(
      roundOut.every((x) => Object.is(x, 0)),
      "incorrect rounding or FMA",
    );
    same(roundOut, roundWant, "noncontracted affine");
    cases++;

    const arena = seeded(Float32Array, 11, 51);
    const initial = arena.slice();
    const reference = arena.slice();
    assert(!mask(arena.subarray(1), arena.subarray(0, 10), 10, 0.25, 1, -1), "partial overlap");
    assert(!mask(arena, new Float64Array(11), 11, 0.25, 1, -1), "exact type");
    assert(!mask(arena, new Float32Array(2), 3, 0.25, 1, -1), "bounds");
    assert(!mask(arena, arena, 2.25, 0.25, 1, -1), "fractional loop count");
    assert(!mask(arena, arena, 0, 0.25, 1, -1), "empty loop declined");
    assert(!mask(arena, arena, 11, 0.2, 1, -1), "inexact cutoff");
    assert(!mask(arena, arena, 11, 0.25, NaN, -1), "NaN output");
    assert(!mask(arena, arena, 11, 0.25, 1, Infinity), "infinite output");
    assert(!mask(arena, arena, 11, 0.25, 1, Number.MAX_VALUE), "float overflow declined");
    const detached = new Float32Array(11);
    hyloDetach(detached.buffer);
    assert(!mask(arena, detached, 11, 0.25, 1, -1), "detached source");
    assert(!mask(detached, arena, 11, 0.25, 1, -1), "detached destination");
    same(arena, initial, "declines never write");
    maskJS(reference.subarray(1), reference.subarray(0, 10), 10, 0.25, 1, -1);
    loweredMask(arena.subarray(1), arena.subarray(0, 10), 10, 0.25, 1, -1, variant);
    same(arena, reference, "partial overlap uses ordered JS effects");
    let gets = 0;
    let coerces = 0;
    const proxy = new Proxy([0, 1, 2], {
      get(target, index) {
        ++gets;
        return target[index];
      },
    });
    const cutoff = {
      valueOf() {
        ++coerces;
        return 0.25;
      },
    };
    const copied = new Float32Array(3);
    loweredMask(copied, proxy, 3, cutoff, 1, 0, variant);
    same(copied, new Float32Array([0, 1, 1]), "proxy and coercion fallback");
    assert(gets === 3 && coerces === 3, "observable fallback work");
    const sharp = new Float32Array([Math.fround(0.2)]);
    loweredMask(sharp, sharp, 1, 0.2, 1, -1, variant);
    same(sharp, new Float32Array([1]), "rounding cutoff early would change outcome");

    const mix = seeded(Float64Array, 140, 5);
    const hi = mix.slice();
    assert(
      affine(mix.subarray(1), mix.subarray(0, 139), mix, 139, 1) === 0,
      "affine partial overlap",
    );
    assert(affine(mix, mix, mix, mix.length, Infinity) === 0, "affine infinite scale");
    assert(affine(mix, values32, mix, 7, 1) === 0, "affine class");
    same(mix, hi, "affine declines never write");
    cases += 5;
  }
  print("PARITY " + JSON.stringify({ byteExactCases: cases, guardVariants: 2 }));
}

function benchmark() {
  const labels = ["js", "scalar", "vector"];
  for (const kind of ["mask", "affine"]) {
    for (const count of [16, 64, 1024, 8192]) {
      const isMask = kind === "mask";
      const ArrayKind = isMask ? Float32Array : Float64Array;
      const out = new ArrayKind(count);
      const input = seeded(ArrayKind, count, 17);
      const add = seeded(ArrayKind, count, 29);
      const expected = new ArrayKind(count);
      if (isMask) maskJS(expected, input, count, 0.25, 1 / 10, -0);
      else affineJS(expected, input, add, count, 1.25);
      const maskWork = [
        () => maskJS(out, input, count, 0.25, 1 / 10, -0),
        () => loweredMask(out, input, count, 0.25, 1 / 10, -0, 0),
        () => loweredMask(out, input, count, 0.25, 1 / 10, -0, 1),
      ];
      const affineWork = [
        () => affineJS(out, input, add, count, 1.25),
        () => loweredAffine(out, input, add, count, 1.25, 0),
        () => loweredAffine(out, input, add, count, 1.25, 1),
      ];
      const work = isMask ? maskWork : affineWork;
      function measure(action, repetitions) {
        const start = performance.now();
        for (let i = 0; i < repetitions; i++) action();
        return performance.now() - start;
      }
      const repeats = work.map((action) => {
        let n = Math.max(32, Math.ceil(65_536 / count));
        let elapsed = measure(action, n);
        while (elapsed < 5) {
          n *= 2;
          elapsed = measure(action, n);
        }
        return Math.max(1, Math.round((n * 12) / elapsed));
      });
      const order = [
        [0, 1, 2],
        [2, 1, 0],
        [1, 2, 0],
        [0, 2, 1],
        [2, 0, 1],
        [1, 0, 2],
      ];
      for (let round = 0; round < order.length; round++) {
        for (const index of order[round]) {
          out.fill(99);
          const elapsed = measure(work[index], repeats[index]);
          same(out, expected, kind + " measured checksum");
          print(
            "TIME " +
              JSON.stringify({
                kind,
                count,
                round,
                mode: labels[index],
                calls: repeats[index],
                ns: (elapsed * 1e6) / repeats[index],
              }),
          );
        }
      }
    }
  }
}

parity();
if (typeof frames !== "number" || frames !== 0) benchmark();
