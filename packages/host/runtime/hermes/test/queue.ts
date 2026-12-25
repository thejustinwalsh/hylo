// What gpu-queue.c must not change: the order of writes, copies and submits, and the errors.
// gpu.sh compares the lines with those of Bun, where each call goes to wgpu at once.
import { install } from "ubrowser/core";
import { createHost } from "../../../webgpu/host.ts";

const host = createHost({ title: "Queue", width: 64, height: 64, offscreen: true });
Object.assign(globalThis, host.globals);
install(host.platform, host.optional);
const adapter = (await navigator.gpu.requestAdapter())!;
const device = await adapter.requestDevice();
device.onuncapturederror = (event) => console.log("uncaptured:", event.error.constructor.name);
const { queue } = device;
const { COPY_SRC, COPY_DST, MAP_READ, UNIFORM } = {
  MAP_READ: 1,
  COPY_SRC: 4,
  COPY_DST: 8,
  UNIFORM: 64,
};
const make = (size: number, usage = COPY_SRC | COPY_DST) => device.createBuffer({ size, usage });
const words = (...values: number[]) => new Uint32Array(values);
const copy = (from: GPUBuffer, to: GPUBuffer, size: number, at = 0) => {
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(from, 0, to, at, size);
  return encoder.finish();
};
const read = async (from: GPUBuffer, size: number) => {
  const to = make(size, MAP_READ | COPY_DST);
  queue.submit([copy(from, to, size)]);
  await to.mapAsync(1);
  const values = [...new Uint32Array(to.getMappedRange().slice(0))];
  to.unmap();
  to.destroy();
  return values.length > 16
    ? values.reduce((sum, value) => (Math.imul(sum, 31) + value) >>> 0, 7)
    : values.join();
};
const errors = async (name: string, action: () => unknown) => {
  device.pushErrorScope("validation");
  try {
    await action();
  } catch (error) {
    console.log(name, "threw", (error as Error).name);
  }
  const error = await device.popErrorScope();
  console.log(name + ":", error ? error.constructor.name : "no error");
};

{
  const a = make(16);
  const log = make(64);
  for (let i = 0; i < 4; i++) {
    queue.writeBuffer(a, 0, words(i, i + 10, i + 20, i + 30));
    queue.submit([copy(a, log, 16, i * 16)]);
  }
  console.log("a write before each of four submits:", await read(log, 64));
  queue.writeBuffer(a, 0, words(1, 2, 3, 4));
  const later = copy(a, log, 16);
  queue.writeBuffer(a, 4, words(9));
  queue.writeBuffer(a, 8, words(8));
  queue.submit([later]);
  queue.writeBuffer(a, 0, words(5, 5, 5, 5));
  console.log(
    "writes after the encoding, before the submit:",
    await read(log, 16),
    "then",
    await read(a, 16),
  );
  queue.writeBuffer(a, 0, words(1));
  queue.writeBuffer(a, 4, words(2, 3));
  queue.writeBuffer(a, 0, words(7));
  console.log("writes side by side and over each other:", await read(a, 16));
}
{
  const many = make(4096 * 4);
  for (let i = 0; i < 4096; i++) queue.writeBuffer(many, ((i * 1021) % 4096) * 4, words(i));
  console.log("4096 writes:", await read(many, 4096 * 4));
  const big = make(1 << 20);
  const values = new Uint32Array(1 << 18).map((_, i) => i * 3);
  queue.writeBuffer(big, 0, words(1, 2, 3));
  queue.writeBuffer(big, 0, values);
  queue.writeBuffer(big, 8, words(4));
  console.log("small, large, small:", await read(big, 1 << 20));
  for (let at = 0; at < 1 << 20; at += 16384)
    queue.writeBuffer(big, at, values, (at / 4 + 5) % 1000, 4096);
  console.log("a megabyte in parts:", await read(big, 1 << 20));
}
{
  const target = make(16);
  const gone = make(16);
  queue.writeBuffer(gone, 0, words(6, 6, 6, 6));
  queue.submit([copy(gone, target, 16)]);
  gone.destroy();
  console.log("a buffer that ends after the submit:", await read(target, 16));
  await errors("a write past the end", () => queue.writeBuffer(target, 12, words(1, 2)));
  await errors("a write to a uniform without COPY_DST", () =>
    queue.writeBuffer(make(16, UNIFORM), 0, words(1)),
  );
  const mapped = device.createBuffer({
    size: 16,
    usage: COPY_SRC | COPY_DST,
    mappedAtCreation: true,
  });
  new Uint32Array(mapped.getMappedRange()).set([1, 2, 3, 4]);
  await errors("a write to a mapped buffer", () => queue.writeBuffer(mapped, 0, words(9)));
  mapped.unmap();
  queue.writeBuffer(mapped, 4, words(9));
  console.log("a write after unmap:", await read(mapped, 16));
  queue.writeBuffer(target, 0, words(3, 1, 4, 1));
  console.log("the queue goes on:", await read(target, 16));
  // wgpu-native ends the program at a write to a destroyed buffer and at a bad submit.
}
{
  const texture = device.createTexture({ size: [2, 2], format: "rgba8uint", usage: 1 | 2 });
  const out = make(1024);
  for (let i = 1; i < 4; i++) {
    queue.writeTexture({ texture }, new Uint8Array(16).fill(i), { bytesPerRow: 8 }, [2, 2]);
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer: out, bytesPerRow: 256 }, [2, 2]);
    queue.submit([encoder.finish()]);
    queue.writeTexture({ texture }, new Uint8Array(16).fill(9), { bytesPerRow: 8 }, [2, 2]);
    console.log("a texture before and after a submit:", await read(out, 8));
  }
  queue.writeBuffer(out, 0, words(1));
  await queue.onSubmittedWorkDone();
  console.log("work done");
}
{
  // A splash page has a device of its own, and draws while the page does.
  const other = (await host.requestSplashDevice()) as unknown as GPUDevice;
  const both = [device, other].map((own) => {
    const buffer = (usage: number) => own.createBuffer({ size: 16, usage });
    return { own, from: buffer(COPY_SRC | COPY_DST), to: buffer(MAP_READ | COPY_DST) };
  });
  for (let i = 0; i < 3; i++)
    for (const { own, from } of both) own.queue.writeBuffer(from, i * 4, words(i + 1));
  for (const { own, from, to } of both) {
    own.queue.writeBuffer(from, 12, words(9));
    const encoder = own.createCommandEncoder();
    encoder.copyBufferToBuffer(from, 0, to, 0, 16);
    own.queue.submit([encoder.finish()]);
  }
  for (const { to } of both) {
    await to.mapAsync(1);
    console.log("one of two devices:", new Uint32Array(to.getMappedRange()).join());
  }
  other.destroy();
  const after = make(16);
  queue.writeBuffer(after, 0, words(5, 6, 7, 8));
  console.log("after the other's end:", await read(after, 16));
}
console.log("queue done");
