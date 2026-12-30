import { strict as assert } from "node:assert";
import { create, globals } from "../binding.ts";
import { configureNativeLibraries } from "../host-paths.ts";
import "../wgpu-source.ts";
import { createPacketHost } from "./registered.ts";
configureNativeLibraries();
const gpu = create([]);
const adapter = await gpu.requestAdapter();
assert(adapter);
const device = (await adapter.requestDevice()) as unknown as GPUDevice;
const host = createPacketHost();
const errors: string[] = [];
device.onuncapturederror = (event) => errors.push(event.error.message);
const {
  GPUTextureUsage: T,
  GPUBufferUsage: B,
  GPUMapMode: M,
} = globals as unknown as typeof globalThis;
const texture = device.createTexture({
  size: [4, 4],
  format: "rgba8unorm",
  usage: T.RENDER_ATTACHMENT | T.COPY_SRC,
});
const view = texture.createView();
const staging = device.createBuffer({ size: 1024, usage: B.COPY_DST | B.MAP_READ });
const module = device.createShaderModule({
  code: `
@group(0) @binding(0) var<uniform> color: vec4f;
@vertex fn vertex(@location(0) pos:vec2f) -> @builtin(position) vec4f {return vec4f(pos,0,1);}
@fragment fn fragment() -> @location(0) vec4f {return color;}`,
});
function makePipeline() {
  return device.createRenderPipeline({
    layout: "auto",
    vertex: {
      module,
      entryPoint: "vertex",
      buffers: [
        { arrayStride: 8, attributes: [{ format: "float32x2", offset: 0, shaderLocation: 0 }] },
      ],
    },
    fragment: { module, entryPoint: "fragment", targets: [{ format: "rgba8unorm" }] },
  });
}
function upload(data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, usage: number) {
  const b = device.createBuffer({ size: data.byteLength, usage: usage | B.COPY_DST });
  device.queue.writeBuffer(b, 0, data);
  return b;
}
const sets = Array.from({ length: 2 }, (_, i) => {
  const pipeline = host.register(1, makePipeline());
  const uniform = upload(new Float32Array([i, 1 - i, 0, 1]), B.UNIFORM);
  const group = host.register(
    2,
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniform } }],
    })
  );
  const vertex = host.register(3, upload(new Float32Array([-1, -1, 3, -1, -1, 3]), B.VERTEX));
  const index = host.register(4, upload(new Uint32Array([1, 2, 3]), B.INDEX));
  return { pipeline, group, vertex, index };
});
async function render(
  usePacket: boolean,
  frames: number,
  mode: "both" | "draw" | "indexed" = "both"
) {
  let ns = 0;
  const before = host.calls;
  const cmd = device.createCommandEncoder();
  for (let n = 0; n < frames; n++) {
    const current = cmd.beginRenderPass({
      colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }],
    });
    const pass = usePacket ? host.start(current) : current;
    const start = Bun.nanoseconds();
    for (let i = 0; i < 64; i++) {
      const { pipeline, group, vertex, index } = sets[i & 1]!;
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.setVertexBuffer(0, vertex, 0, 24);
      pass.setIndexBuffer(index, "uint32");
      if (mode === "draw" || (mode === "both" && i % 2)) pass.draw(3);
      else pass.drawIndexed(3, 1, 0, -1);
    }
    if ("flush" in pass) pass.flush();
    ns += Bun.nanoseconds() - start;
    pass.end();
  }
  cmd.copyTextureToBuffer({ texture }, { buffer: staging, bytesPerRow: 256 }, [4, 4]);
  device.queue.submit([cmd.finish()]);
  const timeout = setTimeout(() => {
    throw Error("Timed out waiting for readback");
  }, 10000);
  try {
    await staging.mapAsync(M.READ);
  } finally {
    clearTimeout(timeout);
  }
  const pixels = new Uint8Array(staging.getMappedRange());
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 4; x++) {
      const offset = y * 256 + x * 4;
      assert.deepEqual(Array.from(pixels.subarray(offset, offset + 4)), [255, 0, 0, 255]);
    }
  staging.unmap();
  if (usePacket) assert.equal(host.calls - before, frames * 2);
  return ns / frames / 1e3;
}
for (const path of [false, true]) {
  await render(path, 3);
  await render(path, 3, "draw");
  await render(path, 3, "indexed");
  await render(path, 50);
}
console.log("All 16 Metal pixels matched on both paths.");
const direct: number[] = [],
  packed: number[] = [];
for (let i = 0; i < 10; i++) {
  for (const path of i % 2 ? [true, false] : [false, true])
    (path ? packed : direct).push(await render(path, 50));
}
assert.deepEqual(errors, []);
console.log(JSON.stringify({ unit: "microseconds per 320 commands", direct, packed }));
host.close();
device.destroy();
adapter.release();
gpu.destroy();
