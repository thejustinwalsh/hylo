globalThis.checkFloatKernels = function () {
  const names = [
    "__hyloIsFloatArray", "__hyloCanUseFloatArray", "__hyloF32Mask", "__hyloF64Affine", "__hyloF64Lerp",
  ];
  function check(test, name) {
    if (!test) throw Error("numeric kernels: " + name);
  }
  function same(got, want, name) {
    const bytes = (array) => new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    const a = bytes(got), b = bytes(want);
    check(a.length === b.length && a.every((v, i) => v === b[i]), name);
  }
  for (const name of names) {
    const desc = Object.getOwnPropertyDescriptor(globalThis, name);
    check(desc && typeof desc.value === "function" &&
      !desc.writable && !desc.enumerable && !desc.configurable, name + " is private and fixed");
  }

  let observed = 0;
  const original32 = new Float32Array(69);
  const proxy = new Proxy(original32, { get() { observed++; } });
  const numberLike = { valueOf() { observed++; return 2; } };
  check(__hyloIsFloatArray(original32, 32), "native Float32 brand");
  check(!__hyloIsFloatArray(original32, 64), "width");
  check(!__hyloIsFloatArray(Object.create(Float32Array.prototype), 32), "fake brand");
  check(!__hyloIsFloatArray(proxy, 32) && !__hyloIsFloatArray(original32, numberLike), "exact brand checks");
  check(__hyloCanUseFloatArray(original32, 32, 69, 0), "valid empty span at view end");
  check(!__hyloCanUseFloatArray(original32, 32, -1, 1) &&
    !__hyloCanUseFloatArray(original32, 32, 0, 4294967296) &&
    !__hyloCanUseFloatArray(original32, 32, 4294967295, 1) &&
    !__hyloCanUseFloatArray(original32, 32, 1, 69) &&
    !__hyloCanUseFloatArray(original32, 32, 0.5, 1) &&
    !__hyloCanUseFloatArray(original32, 32, numberLike, 1), "invalid spans");
  Object.defineProperty(original32, "length", { get() { throw Error("length getter"); } });
  check(__hyloCanUseFloatArray(original32, 32, 1, 67), "only native length");

  // Include finite values, infinities, signed zero and foreign NaN payloads.
  const raw32 = new Uint32Array(original32.buffer);
  const pattern = [0, 0x80000000, 1, 0x3f800000, 0x7f800000, 0xff800000, 0x7f800001, 0xffc00001];
  for (let i = 0; i < raw32.length; i++) raw32[i] = pattern[i % pattern.length];
  const mask = new Float32Array(67), wantMask = mask.slice();
  const source32 = new Float32Array(original32.buffer, 4, 67);
  for (let i = 0; i < source32.length; ++i) wantMask[i] = source32[i] > 0 ? 1 / 10 : -0;
  check(__hyloF32Mask(mask, source32, 67, 0, 1 / 10, -0), "Float32 vector path");
  same(mask, wantMask, "Float32 byte parity");
  const initial32 = new Uint32Array(raw32);
  check(!__hyloF32Mask(new Float32Array(original32.buffer, 8, 67), source32, 67, 0, 1, -1),
    "overlap declines");
  check(!__hyloF32Mask(original32, original32, 69, 0.2, 1, -0) &&
    !__hyloF32Mask(original32, proxy, 69, 0, 1, -0) &&
    !__hyloF32Mask(original32, original32, 69, 0, Infinity, -0) &&
    !__hyloF32Mask(original32, original32, 69, 0, 1, numberLike), "guarded bad Float32 calls");
  same(raw32, initial32, "Float32 declines never write");

  const detached = new Float32Array(1);
  HermesInternal.detachArrayBuffer(detached.buffer);
  check(__hyloIsFloatArray(detached, 32) && !__hyloCanUseFloatArray(detached, 32, 0, 0),
    "detachment preserves brand only");
  check(!__hyloF32Mask(original32, detached, 1, 0, 1, -0), "detached input");

  const left = new Float64Array(133).fill(1 + 2 ** -52);
  const right = new Float64Array(133).fill(-1);
  const affine = new Float64Array(133);
  const expectedAffine = affine.slice();
  const factor = 1 - 2 ** -52;
  for (let i = 0; i < affine.length; ++i) expectedAffine[i] = left[i] * factor + right[i];
  check(__hyloF64Affine(affine, left, right, affine.length, factor) === affine.length, "Float64 vector path");
  same(affine, expectedAffine, "no FMA or Float64 precision loss");

  const a = new Float64Array(136), b = a.slice(), result = a.slice();
  for (let i = 0; i < a.length; i++) {
    a[i] = i / 9 - 4;
    b[i] = 9 - i / 7;
  }
  // A noncanonical NaN in the second tile forces that tile back to JavaScript.
  const raw = new DataView(a.buffer);
  raw.setUint32(72 * 8, 0x17, true);
  raw.setUint32(72 * 8 + 4, 0x7ff00000, true);
  result.set(a);
  const expectedLerp = result.slice();
  const lerp = (out, from, start) => {
    for (let i = start; i < 130; ++i) out[2 + i] = from[2 + i] + (b[3 + i] - from[2 + i]) * 0.875;
  };
  lerp(expectedLerp, expectedLerp, 0);
  const prefix = __hyloF64Lerp(result, 2, result, 2, b, 3, 130, 0.875);
  check(prefix === 64, "lerp in-place accepts a safe prefix");
  same(result.subarray(0, 66), expectedLerp.subarray(0, 66), "completed tile");
  same(result.subarray(66), a.subarray(66), "exceptional tile and tail untouched");
  lerp(result, result, prefix);
  same(result, expectedLerp, "resumed byte parity");
  check(__hyloF64Lerp(result, 3, result, 2, b, 3, 130, 0.875) === 0 &&
    __hyloF64Lerp(result, 2, result, 2, b, 5, 134, 0.875) === 0 &&
    __hyloF64Affine(result, a, b, 1, NaN) === 0, "Float64 guards decline");
  same(result, expectedLerp, "Float64 declines never write");
  check(observed === 0, "guard checks had no user callbacks");
  return true;
};
