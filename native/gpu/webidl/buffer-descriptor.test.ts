import assert from "node:assert/strict";
import { test } from "node:test";
import {
  encodeBufferDescriptor,
  GPUBufferUsage,
  GPUMapMode,
  WEBGPU_BUFFER_USAGE_MASK,
} from "../generated/webgpu-buffer.ts";

test("descriptor defaults, standard usage constants, and safe u64 conversion", () => {
  assert.equal(GPUBufferUsage.COPY_DST, 8);
  assert.equal(GPUBufferUsage.MAP_READ, 1);
  assert.equal(GPUMapMode.READ, 1);
  assert.equal(
    Object.values(GPUBufferUsage).reduce((mask, flag) => mask | flag, 0),
    WEBGPU_BUFFER_USAGE_MASK,
  );
  assert.deepEqual(encodeBufferDescriptor({ size: 16, usage: GPUBufferUsage.COPY_DST }), {
    label: "",
    size: 16n,
    usage: 8,
    mappedAtCreation: false,
  });
  assert.deepEqual(
    encodeBufferDescriptor({
      label: "input",
      size: 2 ** 32,
      usage: GPUBufferUsage.COPY_SRC,
      mappedAtCreation: true,
    }),
    {
      label: "input",
      size: 4294967296n,
      usage: 4,
      mappedAtCreation: true,
    },
  );
});

test("reject unsafe sizes, unknown usage flags and missing required values", () => {
  for (const size of [-1, NaN, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => encodeBufferDescriptor({ size, usage: 1 }), RangeError);
  }
  for (const usage of [-1, 1.5, 0x40000000, 0x100000000]) {
    assert.throws(() => encodeBufferDescriptor({ size: 8, usage }), RangeError);
  }
  assert.throws(() => encodeBufferDescriptor({ usage: 1 } as never), RangeError);
  assert.throws(
    () => encodeBufferDescriptor({ size: 8, usage: 1, mappedAtCreation: "true" } as never),
    TypeError,
  );
});

test("each observable descriptor getter is read once and USVString label is well-formed", () => {
  let reads = 0;
  const descriptor = {
    label: "\ud800",
    get size() {
      reads++;
      return 8;
    },
    usage: GPUBufferUsage.COPY_DST,
  };
  assert.equal(encodeBufferDescriptor(descriptor).label, "�");
  assert.equal(reads, 1);
});
