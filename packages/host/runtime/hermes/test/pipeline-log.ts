// Prints each pipeline that the page makes: the frame, how long the call took, and whether a
// recording has its shaders. Call it after openPage, and before the page's script.
import { toJson, type Recording } from "../../../../bundler/src/recordings.ts";

type Method = (this: object, descriptor: any) => any;

export function logPipelines(frame: () => number, recording?: Recording): void {
  const device = (globalThis as any).GPUDevice.prototype as Record<string, Method>;
  /** A descriptor with the shaders' code in place of the modules, and without its layout. */
  const text = (descriptor: any, codeOf: (module: any) => string | undefined) => {
    const { layout: _, ...rest } = descriptor;
    for (const stage of ["vertex", "fragment", "compute"])
      if (rest[stage]) rest[stage] = { ...rest[stage], module: codeOf(rest[stage].module) ?? "" };
    return JSON.stringify(toJson(rest));
  };
  const known = new Set(
    Object.values(recording?.pipelines ?? {}).map(({ descriptor }) =>
      text(descriptor, (module) => recording!.modules[module]),
    ),
  );
  const code = new WeakMap<object, string>();
  let modules = { frame: -1, count: 0, ms: 0 };
  const flush = () => {
    if (modules.count)
      console.log(
        `shaders: frame ${modules.frame} ${modules.count} in ${modules.ms.toFixed(1)} ms`,
      );
  };
  const create = device.createShaderModule!;
  device.createShaderModule = function (descriptor) {
    const from = performance.now();
    const module = create.call(this, descriptor);
    if (modules.frame !== frame()) {
      flush();
      modules = { frame: frame(), count: 0, ms: 0 };
    }
    modules.count++;
    modules.ms += performance.now() - from;
    code.set(module, descriptor.code);
    return module;
  };
  for (const name of [
    "createRenderPipeline",
    "createRenderPipelineAsync",
    "createComputePipeline",
    "createComputePipelineAsync",
  ]) {
    const make = device[name]!;
    device[name] = function (descriptor) {
      const from = performance.now();
      const at = frame();
      const result = make.call(this, descriptor);
      const ms = (performance.now() - from).toFixed(1);
      const recorded = known.has(text(descriptor, (module) => code.get(module)));
      if (!recorded)
        console.log(
          "new:",
          text(descriptor, (module) => code.get(module)?.slice(0, 300)),
        );
      const say = (more = "") =>
        console.log(
          `pipeline: frame ${at} ${name.slice(6)} ${ms} ms${more} ${recorded ? "recorded" : "NOT RECORDED"} ${descriptor.label ?? ""}`,
        );
      if (typeof result?.then === "function")
        result.then(() =>
          say(` and ${(performance.now() - from).toFixed(0)} ms until frame ${frame()}`),
        );
      else say();
      return result;
    };
  }
}
