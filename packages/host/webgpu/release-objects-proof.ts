// Checks that GPU objects go when no script can reach them, and not before.
// wgpu-native counts its own objects, so this does not trust the module's list.
import { dlopen, ptr } from "bun:ffi";
import { create, globals as untyped } from "./binding.ts";
import { configureNativeLibraries } from "./host-paths.ts";
import { installObjectRelease, releaseAllObjects } from "./release-objects.ts";
import "./wgpu-source.ts";

const globals = untyped as unknown as typeof globalThis;
const check = (ok: unknown, message: string) => {
  if (!ok) throw new Error("Failed: " + message);
  console.log("ok:", message);
};
configureNativeLibraries();
installObjectRelease();
const gpu = create([]);
const device = (await (await gpu.requestAdapter())!.requestDevice()) as unknown as GPUDevice;
const errors: string[] = [];
device.onuncapturederror = (event) => void errors.push(event.error.message);

// WGPUGlobalReport in wgpu.h: surfaces, then these, with four numbers each.
const kinds = [
  ...["adapters", "devices", "queues", "pipelineLayouts", "shaderModules", "bindGroupLayouts"],
  ...["bindGroups", "commandBuffers", "renderBundles", "renderPipelines", "computePipelines"],
  ...["pipelineCaches", "querySets", "buffers", "textures", "textureViews", "samplers"],
];
const { wgpuGenerateReport } = dlopen(process.env.WGPU_NATIVE_LIB!, {
  wgpuGenerateReport: { args: ["ptr", "ptr"], returns: "void" },
}).symbols;
function count(): Record<string, number> {
  const report = new BigUint64Array(4 * (1 + kinds.length));
  wgpuGenerateReport(gpu.instance, ptr(report));
  // Those that the program has a handle of.
  return Object.fromEntries(kinds.map((kind, i) => [kind, Number(report[4 * (i + 1) + 1])]));
}
const total = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);
async function collect() {
  for (let i = 0; i < 4; i++) {
    Bun.gc(true);
    await new Promise((next) => setTimeout(next, 5));
  }
}

const { GPUBufferUsage, GPUTextureUsage } = globals;
const module = device.createShaderModule({
  code: `
@group(0) @binding(0) var<uniform> color: vec4f;
@group(0) @binding(1) var picture: texture_2d<f32>;
@vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn f() -> @location(0) vec4f { return color + textureLoad(picture, vec2u(0, 0), 0); }`,
});
const pipeline = device.createRenderPipeline({
  layout: "auto",
  vertex: { module, entryPoint: "v" },
  fragment: { module, entryPoint: "f", targets: [{ format: "rgba8unorm" }] },
});
const target = device.createTexture({
  size: [4, 4],
  format: "rgba8unorm",
  usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
});
const output = device.createBuffer({
  size: 1024,
  usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
});

/** Only the bind group keeps its buffer, texture, view and layout alive. */
function bind(green: number, blue: number): GPUBindGroup {
  const buffer = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(buffer, 0, new Float32Array([0, green / 255, 0, 1]));
  const texture = device.createTexture({
    size: [1, 1],
    format: "rgba8unorm",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture }, new Uint8Array([0, 0, blue, 0]), {}, [1, 1]);
  return device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer } },
      { binding: 1, resource: texture.createView() },
    ],
  });
}
function draw(group: GPUBindGroup): GPUCommandBuffer {
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store" }],
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.draw(3);
  pass.end();
  encoder.copyTextureToBuffer({ texture: target }, { buffer: output, bytesPerRow: 256 }, [4, 4]);
  return encoder.finish();
}
async function pixel(): Promise<string> {
  await output.mapAsync(globals.GPUMapMode.READ);
  const result = [...new Uint8Array(output.getMappedRange(), 0, 4)].join();
  output.unmap();
  return result;
}

device.queue.submit([draw(bind(1, 1))]);
await collect();
const before = count();
const kept = bind(200, 100);
for (let frame = 0; frame < 400; frame++) device.queue.submit([draw(bind(frame % 256, 7))]);
await collect();
const after = count();
// `kept` holds four more: itself, and what it was made from is not reachable.
const grown = total(after) - total(before);
check(grown <= 8, `400 frames leave no objects behind (${grown} more than before)`);

device.queue.submit([draw(kept)]);
check((await pixel()) === "0,200,100,255", "a bind group still draws after its parts are collected");

let wrong = 0;
for (let frame = 0; frame < 60; frame++) {
  const green = (frame * 37) % 256;
  const commands = draw(bind(green, frame));
  // The commands are all that is left of this frame's objects.
  Bun.gc(true);
  await new Promise((next) => setTimeout(next, 0));
  device.queue.submit([commands]);
  Bun.gc(true);
  if ((await pixel()) !== `0,${green},${frame},255`) wrong++;
}
check(wrong === 0, "objects that commands use stay until the GPU has drawn them");

const once = draw(kept);
device.queue.submit([once]);
const { error } = console;
const said: string[] = [];
console.error = (text: string) => void said.push(text);
device.queue.submit([once]);
console.error = error;
check(said.length === 1, "a command buffer that is submitted twice is an error and not a crash");

const buffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
buffer.destroy();
buffer.destroy();
const gone = device.createTexture({ size: [8, 8], format: "rgba8unorm", usage: 4 });
gone.destroy();
gone.destroy();
check(gone.width === 8, "a script can destroy an object twice and still read it");
check(errors.length === 0, "nothing else reported an error" + errors.join());

await device.queue.onSubmittedWorkDone();
releaseAllObjects();
releaseAllObjects();
const rest = count();
for (const kind of ["adapters", "devices", "queues"]) delete rest[kind];
check(total(rest) === 0, `the end of a page releases the rest ${JSON.stringify(rest)}`);
console.log("GPU objects live as long as they are used");
process.exit(0);
