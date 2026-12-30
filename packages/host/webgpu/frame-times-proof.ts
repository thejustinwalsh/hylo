// Checks the GPU times of frame-times.ts: they are in nanoseconds and not rounded, a longer
// pass takes longer, and they fit in the time that the program waited.
import { create, globals as untyped } from "./binding.ts";
import { configureNativeLibraries } from "./host-paths.ts";
import { FrameTimes, isRounded, ownTimes } from "./frame-times.ts";
import "./wgpu-source.ts";

const globals = untyped as unknown as typeof globalThis;
Object.assign(globalThis, {
  GPUTextureUsage: globals.GPUTextureUsage,
  GPUBufferUsage: globals.GPUBufferUsage,
});
const check = (ok: unknown, message: string) => {
  if (!ok) throw new Error("Failed: " + message);
  console.log("ok:", message);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

check(same(ownTimes([[0, 4], [1, 3], [6, 7]]), [2, 2, 1]), "overlapping passes share the time"); // prettier-ignore
check(same(ownTimes([]), []), "a frame can have no passes");
check(isRounded([65536n, 196608n]) && isRounded([100_000n, 300_000n]), "rounded times are found");
check(!isRounded([65536n, 196609n]) && !isRounded([]), "exact times are not called rounded");

configureNativeLibraries();
const backend = { darwin: "metal", win32: "d3d12" }[process.platform as string] ?? "vulkan";
const gpu = create(["backend=" + backend]) as unknown as GPU;
const times = new FrameTimes();
times.watch(gpu);
const adapter = (await gpu.requestAdapter())!;
if (!adapter.features.has("timestamp-query")) {
  const device = await adapter.requestDevice();
  times.frame(performance.now(), 0);
  check((await times.report()).noGpuTimes, "the report says that this GPU has no times");
  device.destroy();
  process.exit(0);
}
const device = await adapter.requestDevice();
const failures: string[] = [];
device.onuncapturederror = ({ error }) => void failures.push(error.message);
check(device.features.has("timestamp-query"), "the device has the feature without being asked");

const module = (rounds: number) =>
  device.createShaderModule({
    code: `
@vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f {
  var q = p / 64.0;
  for (var i = 0; i < ${rounds}; i++) { q = sin(q * 1.7 + q.yzwx) + sqrt(abs(q.wzyx)); }
  return q;
}`,
  });
const pipeline = (rounds: number) => {
  const shader = module(rounds);
  return device.createRenderPipeline({
    layout: "auto",
    vertex: { module: shader, entryPoint: "v" },
    fragment: { module: shader, entryPoint: "f", targets: [{ format: "rgba8unorm" }] },
  });
};
const target = device.createTexture({
  size: [1024, 1024],
  format: "rgba8unorm",
  usage: GPUTextureUsage.RENDER_ATTACHMENT,
});
const draws = [
  { label: "short", pipeline: pipeline(20) },
  { label: "long", pipeline: pipeline(400) },
];
const waited: number[] = [];
times.reset();
for (let frame = 0; frame < 40; frame++) {
  const start = performance.now();
  const encoder = device.createCommandEncoder();
  for (const { label, pipeline } of draws) {
    const descriptor: GPURenderPassDescriptor = {
      label,
      colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store" }],
    };
    const pass = encoder.beginRenderPass(descriptor);
    if (!frame && "timestampWrites" in descriptor) failures.push("the descriptor was changed");
    pass.setPipeline(pipeline);
    pass.draw(3);
    pass.end();
  }
  device.queue.submit([encoder.finish()]);
  times.frame(performance.now(), performance.now() - start);
  await device.queue.onSubmittedWorkDone();
  waited.push(performance.now() - start);
}
const report = await times.report();
console.log(JSON.stringify(report));
const [short, long] = ["short", "long"].map((name) => report.passes.find((p) => p.name === name));
waited.sort((a, b) => a - b);
check(report.gpuFrames >= 30, "almost every frame has a GPU time");
check(!report.rounded, "the times are exact");
check(short!.median > 0 && long!.median > short!.median, "the longer shader has a higher median GPU time");
check(
  report.gpuMs!.median > waited[20]! * 0.1 && report.gpuMs!.median <= waited[20]!,
  `the GPU time fits in the ${waited[20]!.toFixed(2)} ms that the program waited`,
);

// The times that a page takes by itself, as three.js does: the copy is in the same commands.
const own = device.createQuerySet({ type: "timestamp", count: 6 });
const resolved = device.createBuffer({ size: 48, usage: 512 | 4 });
const read = device.createBuffer({ size: 48, usage: 8 | 1 });
// Other work on the GPU can delay any pass. Compare the middle pass with
// both neighbors in the same submission, without assuming a hardware speed ratio.
let longer = 0;
for (let frame = 0; frame < 9; frame++) {
  const encoder = device.createCommandEncoder();
  [draws[0]!, draws[1]!, draws[0]!].forEach(({ pipeline }, i) => {
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store" }],
      timestampWrites: {
        querySet: own,
        beginningOfPassWriteIndex: i * 2,
        endOfPassWriteIndex: i * 2 + 1,
      },
    });
    pass.setPipeline(pipeline);
    pass.draw(3);
    pass.end();
  });
  encoder.resolveQuerySet(own, 0, 6, resolved, 0);
  encoder.copyBufferToBuffer(resolved, 0, read, 0, 48);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(1);
  const [start, first, , second, , third] = new BigUint64Array(read.getMappedRange());
  const ends = [first!, second!, third!].map((end) => Number(end - start!) / 1e6);
  read.unmap();
  if (!(ends[0]! > 0 && ends[1]! > ends[0]! && ends[2]! > ends[1]!))
    failures.push(`the passes of a page ended at ${ends.join(", ")} ms`);
  if (ends[1]! - ends[0]! > Math.max(ends[0]!, ends[2]! - ends[1]!)) longer++;
}
check(longer >= 7, `the longer shader took more time than both neighbors in ${longer}/9 submissions`);
check(!failures.length, "a page can time its own passes, and there were no errors " + failures.join("; "));
process.exit(0);
