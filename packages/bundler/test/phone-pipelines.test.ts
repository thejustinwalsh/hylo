import { expect, it } from "vitest";
import { forWindow, handOut } from "../../host/runtime/hermes/phone/made-pipelines.ts";
import { hash, pipelineKey, toJson, type Json, type PipelineRecord } from "../src/recordings.ts";

const code = "@fragment fn main() {}";
const group = { entries: [{ binding: 0, visibility: 2, buffer: { type: "uniform" } }] };
const target = (format: string) => ({ entryPoint: "main", targets: [{ format }] });

/** A device that counts what it compiles. */
function fakeDevice() {
  const made: string[] = [];
  const pipeline = (from: string) => (descriptor: { label?: string }) => {
    made.push(from);
    return { label: descriptor.label ?? "", from };
  };
  const device = {
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: pipeline("page"),
    createComputePipeline: pipeline("page"),
    createRenderPipelineAsync: async (descriptor: object) => pipeline("async")(descriptor),
    createComputePipelineAsync: async (descriptor: object) => pipeline("async")(descriptor),
  };
  return { made, device: device as unknown as GPUDevice };
}
const describe = (device: GPUDevice, format: string, layout = group) =>
  ({
    label: "gems",
    layout: device.createPipelineLayout({
      bindGroupLayouts: [device.createBindGroupLayout(layout as never)],
    }),
    fragment: { ...target(format), module: device.createShaderModule({ code }) },
  }) as unknown as GPURenderPipelineDescriptor;
const precache = (device: GPUDevice) =>
  device.createRenderPipelineAsync(describe(device, "rgba8unorm"));
const recorded = (format: string) => {
  const record: PipelineRecord = {
    kind: "render",
    layout: [toJson(group)],
    descriptor: { fragment: { ...target(format), module: hash(code) } as Json },
  };
  return {
    version: 1 as const,
    modules: { [hash(code)]: code },
    pipelines: { [pipelineKey(record)]: record },
  };
};

it("gives a made pipeline to the page once, with the page's label", async () => {
  const { made, device } = fakeDevice();
  await handOut(device, recorded("rgba8unorm"), precache);
  expect(made).toEqual(["async"]);
  expect(device.createRenderPipeline(describe(device, "rgba8unorm"))).toEqual({
    label: "gems",
    from: "async",
  });
  expect(made).toEqual(["async"]);
  device.createRenderPipeline(describe(device, "rgba8unorm"));
  expect(made).toEqual(["async", "page"]);
});

it("makes a pipeline that differs in its format or its layout", async () => {
  const { made, device } = fakeDevice();
  await handOut(device, recorded("rgba8unorm"), precache);
  device.createRenderPipeline(describe(device, "rgba16float"));
  device.createRenderPipeline(describe(device, "rgba8unorm", { entries: [] }));
  expect(made).toEqual(["async", "page", "page"]);
});

it("gives a pipeline for the window the format of this window", () => {
  const formats = (recording: ReturnType<typeof recorded>, format: string) =>
    Object.values(forWindow(recording, format).pipelines).map(
      ({ descriptor }) => (descriptor.fragment as any).targets[0].format,
    );
  expect(formats(recorded("bgra8unorm"), "rgba8unorm")).toEqual(["rgba8unorm"]);
  expect(formats(recorded("bgra8unorm"), "bgra8unorm")).toEqual(["bgra8unorm"]);
  expect(formats(recorded("rgba16float"), "rgba8unorm")).toEqual(["rgba16float"]);
});

it("waits only for the pipelines of the first picture", async () => {
  const { made, device } = fakeDevice();
  const [now, later] = [recorded("rgba8unorm"), recorded("rgba16float")];
  for (const key in later.pipelines) Object.assign(later.pipelines[key]!, { later: true });
  const recording = { ...now, pipelines: { ...now.pipelines, ...later.pipelines } };
  const asked: [number, boolean][] = [];
  let nextFrame = () => {};
  await handOut(
    device,
    recording,
    async (maker, each, isLater) => {
      asked.push([Object.keys(each.pipelines).length, isLater]);
      const format = isLater ? "rgba16float" : "rgba8unorm";
      await maker.createRenderPipelineAsync(describe(maker, format));
    },
    () => new Promise<void>((next) => (nextFrame = next)),
  );
  expect(asked).toEqual([[1, false]]);
  // The page is faster than the frame that would make it.
  device.createRenderPipeline(describe(device, "rgba16float"));
  expect(made).toEqual(["async", "page"]);
  nextFrame();
  await new Promise((done) => setTimeout(done));
  expect(asked).toEqual([
    [1, false],
    [1, true],
  ]);
  device.createRenderPipeline(describe(device, "rgba16float"));
  expect(made).toEqual(["async", "page", "async"]);
});
