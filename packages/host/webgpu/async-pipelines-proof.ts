// Checks the pipelines made on other threads: they draw what the others draw,
// their errors reach only their promise, and the main thread keeps running.
import { create, globals as untyped } from "./binding.ts";
import { configureNativeLibraries, domLibrary } from "./host-paths.ts";
import { GPUPipelineError, installAsyncPipelines } from "./async-pipelines.ts";
import { installObjectRelease, observeBindings } from "./release-objects.ts";
import "./wgpu-source.ts";

const globals = untyped as unknown as typeof globalThis;
const uncaptured: string[] = [];
const check = (ok: unknown, message: string) => {
  if (!ok) throw new Error("Failed: " + message);
  console.log("ok:", message);
};
configureNativeLibraries();
installObjectRelease();
installAsyncPipelines();
const adapter = await create(["backend=metal"]).requestAdapter();
const device = (await adapter!.requestDevice()) as unknown as GPUDevice;
device.onuncapturederror = (event) => {
  uncaptured.push(event.error.message);
  console.error(event.error.message);
};

const nonce = Math.random();
/** A shader that no cache has seen and that takes Metal a while. */
const module = (seed: number, size = 60) =>
  device.createShaderModule({
    code: `
@vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
${Array.from({ length: size }, (_, i) => `fn step_${i}(p: vec4f) -> vec4f { var q = p; for (var j = 0; j < 9; j++) { q = sin(q * ${(nonce + i).toFixed(7)} + cos(q.yzwx * f32(j))) + sqrt(abs(q.wzyx)); } return q; }`).join("\n")}
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f {
  var c = p / 64.0 + ${seed.toFixed(3)};
  ${Array.from({ length: size }, (_, i) => `c = step_${i}(c);`).join("\n  ")}
  return vec4f(fract(c.xyz), 1.0);
}`,
  });
const descriptor = (shader: GPUShaderModule, entryPoint = "f"): GPURenderPipelineDescriptor => ({
  layout: device.createPipelineLayout({ bindGroupLayouts: [] }),
  vertex: { module: shader, entryPoint: "v" },
  fragment: { module: shader, entryPoint, targets: [{ format: "rgba8unorm" }] },
});
async function draw(pipeline: GPURenderPipeline) {
  const texture = device.createTexture({
    size: [64, 64],
    format: "rgba8unorm",
    usage: globals.GPUTextureUsage.RENDER_ATTACHMENT | globals.GPUTextureUsage.COPY_SRC,
  });
  const buffer = device.createBuffer({
    size: 256 * 64,
    usage: globals.GPUBufferUsage.COPY_DST | globals.GPUBufferUsage.MAP_READ,
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: texture.createView(), loadOp: "clear", storeOp: "store" }],
  });
  pass.setPipeline(pipeline);
  pass.draw(3);
  pass.end();
  encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: 256 }, [64, 64]);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(globals.GPUMapMode.READ);
  return Bun.hash(new Uint8Array(buffer.getMappedRange()));
}

const [problem] = (await module(0).getCompilationInfo()).messages;
check(!problem, "the test shader is valid" + (problem ? ": " + problem.message : ""));
const alone = performance.now();
device.createRenderPipeline(descriptor(module(0.5)));
const sync = performance.now() - alone;

// Keep drawing on this thread while eight shaders compile on others.
const busy = device.createRenderPipeline(descriptor(module(0, 1)));
await draw(busy);
let frames = 0;
let longest = 0;
let compiling = true;
const started = performance.now();
const modules = Array.from({ length: 8 }, (_, i) => module(i + 1));
const compiled = Promise.all(
  modules.map((shader) => device.createRenderPipelineAsync(descriptor(shader))),
).finally(() => (compiling = false));
while (compiling) {
  const start = performance.now();
  await draw(busy);
  longest = Math.max(longest, performance.now() - start);
  frames++;
  Bun.gc(true);
  await Bun.sleep(1);
}
const pipelines = await compiled;
const total = performance.now() - started;
console.log(
  `one on this thread: ${sync.toFixed()} ms; eight on others: ${total.toFixed()} ms, with ${frames} draws here, the longest ${longest.toFixed(1)} ms`,
);
check(frames > 2 && longest < sync / 2, "this thread draws while others compile");
for (const [i, pipeline] of pipelines.entries())
  if ((await draw(pipeline)) !== (await draw(device.createRenderPipeline(descriptor(modules[i]!)))))
    throw new Error(`Pipeline ${i} draws other pixels`);
check(true, "eight pipelines draw the same pixels as the synchronous call");

device.pushErrorScope("validation");
const bad = device.createRenderPipelineAsync(descriptor(modules[0]!, "missing"));
const outcome = bad.then(
  () => undefined,
  (reason: unknown) => reason,
);
// wgpu-native 29 has one stack of error scopes for all threads, so there only one job at a time
// surely gets its own error. The library of ../one-wgpu has a stack for each.
const scopes = domLibrary === process.env.WGPU_NATIVE_LIB || process.argv.includes("--scopes");
if (!scopes) await outcome;
const good = device.createRenderPipelineAsync(descriptor(modules[1]!));
const error = await outcome;
check(
  error instanceof GPUPipelineError && /missing/i.test(error.message),
  "an invalid pipeline rejects its promise with the reason",
);
await good;
check((await device.popErrorScope()) === null, "its error does not reach a scope of this thread");
check(!uncaptured.length, "no error is left uncaptured");

// Many valid and invalid pipelines at once, while this thread has scopes and errors of its own.
if (scopes) {
  const wrong: string[] = [];
  const jobs = Array.from({ length: 48 }, async (_, i) => {
    const entry = i % 2 ? `missing_${i}_` : "f";
    const result = await device
      .createRenderPipelineAsync(descriptor(modules[i % modules.length]!, entry))
      .then(
        () => "",
        (reason: Error) => reason.message,
      );
    const right = i % 2 ? result.includes(entry) : result === "";
    if (!right) wrong.push(`pipeline ${i}: ${result || "no error"}`);
  });
  let pending = true;
  const all = Promise.all(jobs).then(() => (pending = false));
  let used = 0;
  for (; pending; used++) {
    const bad = used % 2 === 1;
    device.pushErrorScope("validation");
    await Bun.sleep(1);
    if (bad) device.createBuffer({ label: `page_${used}_`, size: 4, usage: 0 });
    await Bun.sleep(1);
    const message = (await device.popErrorScope())?.message ?? "";
    if (bad ? !message.includes(`page_${used}_`) : message)
      wrong.push(`scope ${used}: ${message || "no error"}`);
  }
  await all;
  if (wrong.length) console.error(wrong.slice(0, 6).join("\n"));
  check(used > 3, `this thread used ${used} scopes meanwhile`);
  check(!wrong.length, `each error reaches its own pipeline or scope (${wrong.length} did not)`);
  check(!uncaptured.length, "still no error is left uncaptured");
} else console.log("not checked: wgpu-native 29 mixes the error scopes of threads");

// Packet replay needs the same device and release notification for a pipeline
// returned by a background job as for one made on the calling thread.
const bindings = new Map<object, number>();
let next = 0;
observeBindings({
  bind(object, _handle, owner) {
    if (!(object instanceof globals.GPURenderPipeline || object instanceof globals.GPUComputePipeline))
      return 0;
    if (owner !== device) throw new Error("Async pipeline lost its device");
    bindings.set(object, ++next);
    return next;
  },
  unbind(key, object) {
    if (!object || bindings.get(object) !== key) throw new Error("Unexpected pipeline release");
    bindings.delete(object);
  },
});
const render = await device.createRenderPipelineAsync(descriptor(modules[0]!));
const compute = await device.createComputePipelineAsync({
  layout: "auto",
  compute: {
    module: device.createShaderModule({ code: "@compute @workgroup_size(1) fn c() {}" }),
    entryPoint: "c",
  },
});
check(compute instanceof globals.GPUComputePipeline, "a compute pipeline");
check(bindings.has(render) && bindings.has(compute), "async pipelines retain their device");
for (const pipeline of [render, compute]) {
  const resource = pipeline as unknown as { release(): void };
  resource.release();
  resource.release();
}
check(bindings.size === 0, "each async pipeline is unbound exactly once");
observeBindings(undefined);
process.exit(0);
