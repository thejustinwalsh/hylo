// Real native wgpu buffer transfers through the generated ABI. The API's
// map ticket copies ready bytes out and unmaps; this is the first buffer
// boundary, not a full browser GPUBuffer.getMappedRange implementation.
import assert from "node:assert/strict";
import { dlopen, ptr } from "bun:ffi";
import { metalSymbols, MetalStatus } from "../../../native/gpu/generated/metal-ffi.ts";
import {
  encodeBufferDescriptor,
  GPUBufferUsage,
  type WebGPUBufferDescriptor,
} from "../../../native/gpu/generated/webgpu-buffer.ts";

type NativeSymbols = ReturnType<typeof dlopen<typeof metalSymbols>>["symbols"];

export async function checkBuffers(rust: NativeSymbols, ctx: number, otherCtx: number) {
  const check = (status: number) => assert.equal(status, MetalStatus.OK);
  const create = (descriptor: WebGPUBufferDescriptor) => {
    const value = encodeBufferDescriptor(descriptor);
    const handle = rust.hylo_gpu_buffer_create(
      ctx,
      value.size,
      value.usage,
      value.mappedAtCreation,
    );
    assert.ok(handle, value.label + " create failed: " + rust.hylo_gpu_metal_last_status());
    return { handle, label: value.label, size: descriptor.size, usage: value.usage };
  };
  assert.equal(rust.hylo_gpu_buffer_create(ctx, 16n, 0x40000000, false), 0);
  assert.equal(rust.hylo_gpu_metal_last_status(), MetalStatus.INVALID_ARGUMENT);
  assert.equal(rust.hylo_gpu_buffer_create(ctx, 16n, GPUBufferUsage.COPY_DST, true), 0);
  assert.equal(rust.hylo_gpu_metal_last_status(), MetalStatus.INVALID_ARGUMENT);

  const source = create({
    label: "source",
    size: 32,
    usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  const staging = create({
    label: "staging",
    size: 32,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  assert.equal(rust.hylo_gpu_buffer_count(ctx), 2);
  assert.equal(rust.hylo_gpu_pending_count(ctx), 0);
  const input = Uint8Array.from({ length: 32 }, (_, i) => i);
  const output = new Uint8Array(16).fill(0xee);
  const sentinel = Array.from(output);
  const expected = [...input.slice(8, 24)];

  assert.equal(
    rust.hylo_gpu_buffer_write(otherCtx, source.handle, 0n, ptr(input), 32n),
    MetalStatus.OWNER_MISMATCH,
  );
  check(rust.hylo_gpu_buffer_write(ctx, source.handle, 0n, ptr(input), 32n));
  assert.equal(
    rust.hylo_gpu_buffer_write(ctx, source.handle, 0n, ptr(input), 3n),
    MetalStatus.INVALID_ARGUMENT,
  );
  check(rust.hylo_gpu_buffer_copy(ctx, source.handle, 8n, staging.handle, 0n, 16n));

  const ticket = rust.hylo_gpu_buffer_map_read(ctx, staging.handle, 0n, 16n);
  assert.ok(ticket);
  assert.equal(rust.hylo_gpu_pending_count(ctx), 1);
  assert.equal(rust.hylo_gpu_buffer_map_read(ctx, staging.handle, 0n, 16n), 0);
  assert.equal(rust.hylo_gpu_metal_last_status(), MetalStatus.MAP_STATE);
  assert.equal(rust.hylo_gpu_buffer_destroy(ctx, staging.handle), MetalStatus.MAP_STATE);
  assert.equal(rust.hylo_gpu_metal_destroy(ctx), MetalStatus.CONTEXT_HAS_PENDING);
  assert.equal(
    rust.hylo_gpu_buffer_take_read(otherCtx, ticket, ptr(output), 16n),
    MetalStatus.OWNER_MISMATCH,
  );
  assert.deepEqual([...output], sentinel);
  assert.equal(rust.hylo_gpu_buffer_take_read(ctx, ticket, ptr(output), 16n), MetalStatus.SKIP);
  assert.deepEqual([...output], sentinel);
  assert.equal(
    rust.hylo_gpu_buffer_take_read(ctx, ticket, ptr(output), 15n),
    MetalStatus.INVALID_ARGUMENT,
  );
  assert.deepEqual([...output], sentinel);

  let ready = false;
  const deadline = performance.now() + 5000;
  for (let attempts = 0; attempts < 1000 && !ready; attempts++) {
    assert.ok(performance.now() < deadline, "map callback deadline");
    check(rust.hylo_gpu_poll(ctx));
    const status = rust.hylo_gpu_buffer_take_read(ctx, ticket, ptr(output), 16n);
    if (status === MetalStatus.SKIP) {
      assert.deepEqual([...output], sentinel);
      await Bun.sleep(2);
    } else {
      check(status);
      ready = true;
    }
  }
  assert.ok(ready);
  assert.equal(rust.hylo_gpu_pending_count(ctx), 0);
  assert.deepEqual([...output], expected);
  assert.equal(
    rust.hylo_gpu_buffer_take_read(ctx, ticket, ptr(output), 16n),
    MetalStatus.INVALID_HANDLE,
  );

  const cancelled = rust.hylo_gpu_buffer_map_read(ctx, staging.handle, 0n, 16n);
  assert.ok(cancelled);
  check(rust.hylo_gpu_buffer_cancel_read(ctx, cancelled));
  assert.equal(rust.hylo_gpu_pending_count(ctx), 1);
  assert.equal(rust.hylo_gpu_buffer_destroy(ctx, staging.handle), MetalStatus.MAP_STATE);
  let cancelledAndRetired = false;
  const cancelDeadline = performance.now() + 5000;
  for (let attempts = 0; attempts < 1000 && !cancelledAndRetired; attempts++) {
    assert.ok(performance.now() < cancelDeadline, "cancelled map callback deadline");
    check(rust.hylo_gpu_poll(ctx));
    const status = rust.hylo_gpu_buffer_destroy(ctx, staging.handle);
    if (status === MetalStatus.MAP_STATE) await Bun.sleep(2);
    else {
      check(status);
      cancelledAndRetired = true;
    }
  }
  assert.ok(cancelledAndRetired);
  assert.equal(rust.hylo_gpu_pending_count(ctx), 0);
  check(rust.hylo_gpu_buffer_destroy(ctx, source.handle));
  assert.equal(rust.hylo_gpu_buffer_count(ctx), 0);
  assert.equal(rust.hylo_gpu_buffer_destroy(ctx, source.handle), MetalStatus.INVALID_HANDLE);
  return {
    descriptor: { size: source.size, usage: source.usage },
    copiedBytes: [...output],
    expected,
    pendingTakePreservedOutput: true,
    cancelledAndRetired,
    ownerMismatchRejected: true,
    duplicateMapRejected: true,
    contextDestroyWhilePendingRejected: true,
    staleHandleRejected: true,
    liveBuffersAfterRetirement: rust.hylo_gpu_buffer_count(ctx),
    pendingTicketsAfterRetirement: rust.hylo_gpu_pending_count(ctx),
  };
}
