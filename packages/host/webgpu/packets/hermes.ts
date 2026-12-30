// Exercise the phone installer against the pinned wgpu-bun and actual Metal
// objects. Bun supplies the six ABI entries that Static Hermes normally generates.
import { strict as assert } from "node:assert";
import { dlopen, ptr, type Pointer } from "bun:ffi";
import { create, globals } from "../binding.ts";
import { configureNativeLibraries } from "../host-paths.ts";
import { installObjectRelease, releaseAllObjects } from "../release-objects.ts";
import "../wgpu-source.ts";

const { symbols } = dlopen(import.meta.dir + "/../.reports/packets/metal.dylib", {
  hylo_packets_enabled: { args: [], returns: "u32" },
  hylo_packets_open: { args: [], returns: "ptr" },
  hylo_packets_close: { args: ["ptr"], returns: "void" },
  hylo_packets_bind: { args: ["ptr", "u32", "ptr"], returns: "u32" },
  hylo_packets_unbind: { args: ["ptr", "u32"], returns: "void" },
  hylo_packets_play: { args: ["ptr", "ptr", "ptr", "u32", "ptr", "u32"], returns: "i32" },
});
const packets: number[][] = [];
let bound = 0;
let notified = false;
const prototype = globals.GPUDevice.prototype as unknown as {
  handleUncapturedError(type: number, message: string): void;
};
const report = prototype.handleUncapturedError;
prototype.handleUncapturedError = function (type, message) {
  if (message === "test callback") notified = true;
  else report.call(this, type, message);
};
const calls = {
  ...symbols,
  hylo_packets_bind(r: Pointer, kind: number, value: Pointer) {
    bound++;
    return symbols.hylo_packets_bind(r, kind, value);
  },
  hylo_packets_unbind(r: Pointer, key: number) {
    bound--;
    symbols.hylo_packets_unbind(r, key);
  },
  hylo_packets_play(
    r: Pointer,
    pass: Pointer,
    words: Uint32Array,
    length: number,
    keys: Uint32Array,
    count: number,
  ) {
    packets.push(Array.from(words).filter((_, i) => i % 6 === 0));
    if (packets.length === 1) {
      // Simulate a synchronous wgpu error while JS storage is on loan.
      prototype.handleUncapturedError.call(device, 2, "test callback");
      assert.equal(notified, false);
    }
    return symbols.hylo_packets_play(r, pass, ptr(words), length, ptr(keys), count);
  },
};
const runtime = globalThis as typeof globalThis & {
  hyloHermes: { calls: typeof calls };
  hyloEnd?: () => void;
};
runtime.hyloHermes = { calls };
configureNativeLibraries();
const { installPackets } = await import("../../runtime/hermes/packets.ts");
installPackets();
installPackets();
installObjectRelease();
const gpu = create([]);
const adapter = await gpu.requestAdapter();
assert(adapter);
const device = (await adapter.requestDevice()) as unknown as GPUDevice;
const {
  GPUTextureUsage: T,
  GPUBufferUsage: B,
  GPUMapMode: M,
} = globals as unknown as typeof globalThis;
const target = device.createTexture({
  size: [2, 1],
  format: "rgba8unorm",
  usage: T.RENDER_ATTACHMENT | T.COPY_SRC,
});
const read = device.createBuffer({ size: 256, usage: B.COPY_DST | B.MAP_READ });
function buffer(data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, usage: number) {
  const obj = device.createBuffer({ size: data.byteLength, usage: usage | B.COPY_DST });
  device.queue.writeBuffer(obj, 0, data);
  return obj;
}
const vertex = buffer(new Float32Array([-1, -1, 3, -1, -1, 3]), B.VERTEX);
const index = buffer(new Uint32Array([1, 2, 3]), B.INDEX);
const shader = device.createShaderModule({
  code: `
@group(0) @binding(0) var<uniform> color: vec4f;
@vertex fn vs(@location(0) p:vec2f) -> @builtin(position) vec4f { return vec4f(p,0,1); }
@fragment fn fs() -> @location(0) vec4f {return color;}`,
});
const pipeline = device.createRenderPipeline({
  layout: "auto",
  vertex: {
    module: shader,
    entryPoint: "vs",
    buffers: [
      { arrayStride: 8, attributes: [{ shaderLocation: 0, format: "float32x2", offset: 0 }] },
    ],
  },
  fragment: { module: shader, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] },
});
function group(red: number) {
  const value = buffer(new Float32Array([red, 1 - red, 0, 1]), B.UNIFORM);
  return device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: value } }],
  });
}
const red = group(1),
  green = group(0);
const command = device.createCommandEncoder();
const pass = command.beginRenderPass({
  colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store" }],
});
pass.setPipeline(pipeline);
pass.setVertexBuffer(0, vertex);
pass.setIndexBuffer(index, "uint32");
pass.setBindGroup(0, red);
assert.equal(packets.length, 0);
pass.setScissorRect(0, 0, 1, 1);
// This draw must observe red even though the bind itself takes the direct path.
function* drawing(): Generator<number> {
  pass.draw(3);
}
pass.setBindGroup(0, green, drawing());
assert.deepEqual(packets, [[1, 3, 4, 2], [5]]);
pass.setScissorRect(1, 0, 1, 1);
function* releasing(): Generator<number> {
  (red as unknown as { release(): void }).release();
}
assert.throws(() => pass.setBindGroup(0, red, releasing()), /released GPU resource/);
assert.throws(() => pass.setBindGroup(0, red), /released GPU resource/);
pass.setBindGroup(0, green);
pass.drawIndexed(3, 1, 0, -1);
function* ending(): Generator<number> {
  pass.end();
}
const ended = /render pass has ended/;
assert.throws(() => pass.setBindGroup(0, green, ending()), ended);
assert.throws(() => pass.draw(3), ended);
assert.throws(() => pass.setBindGroup(0, green, []), ended);
assert.throws(() => pass.setViewport(0, 0, 1, 1, 0, 1), ended);
assert.throws(() => pass.setScissorRect(0, 0, 1, 1), ended);
assert.throws(() => pass.setBlendConstant([1, 0, 0, 1]), ended);
assert.throws(() => pass.end(), ended);
assert.deepEqual(packets, [[1, 3, 4, 2], [5], [2, 6]]);
command.copyTextureToBuffer({ texture: target }, { buffer: read, bytesPerRow: 256 }, [2, 1]);
device.queue.submit([command.finish()]);
const timeout = setTimeout(() => {
  throw Error("Timed out waiting for readback");
}, 10000);
try {
  await read.mapAsync(M.READ);
} finally {
  clearTimeout(timeout);
}
assert.deepEqual(
  [...new Uint8Array(read.getMappedRange(), 0, 8)],
  [255, 0, 0, 255, 0, 255, 0, 255],
);
read.unmap();
assert.equal(notified, true);
assert(bound > 0);
releaseAllObjects();
assert.equal(bound, 0);
runtime.hyloEnd!();
device.destroy();
adapter.release();
gpu.destroy();
console.log("Phone packet hooks, ordered barriers, readback and release passed");
