// Keeps each WGSL module and pipeline that the page creates, so that a build
// can list them beside the Metal shaders it recorded.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { globals } from "../webgpu/binding.ts";

type Method = (this: object, descriptor: never) => unknown;
type Stage = { module: object; entryPoint?: string } | undefined;

/** Install after the other patches of the binding. Returns the function that writes the files. */
export function recordShaders(): (directory: string) => void {
  const device = (globals as unknown as Record<string, { prototype: Record<string, Method> }>)
    .GPUDevice!.prototype;
  const modules: string[] = [];
  const indexes = new WeakMap<object, number>();
  const pipelines: object[] = [];
  const stage = (value: Stage) =>
    value && { module: indexes.get(value.module), entryPoint: value.entryPoint };

  const createShaderModule = device.createShaderModule!;
  device.createShaderModule = function (descriptor: never) {
    const module = createShaderModule.call(this, descriptor) as object;
    indexes.set(module, modules.push((descriptor as { code: string }).code) - 1);
    return module;
  };
  const createRenderPipeline = device.createRenderPipeline!;
  device.createRenderPipeline = function (descriptor: never) {
    const { label, vertex, fragment, primitive, depthStencil, multisample } =
      descriptor as GPURenderPipelineDescriptor;
    pipelines.push({
      kind: "render",
      label,
      vertex: stage(vertex),
      fragment: stage(fragment),
      vertexBuffers: [...(vertex.buffers ?? [])].length,
      targets: [...(fragment?.targets ?? [])].map((target) => target?.format),
      topology: primitive?.topology,
      depthFormat: depthStencil?.format,
      samples: multisample?.count,
    });
    return createRenderPipeline.call(this, descriptor);
  };
  const createComputePipeline = device.createComputePipeline!;
  device.createComputePipeline = function (descriptor: never) {
    const { label, compute } = descriptor as GPUComputePipelineDescriptor;
    pipelines.push({ kind: "compute", label, compute: stage(compute) });
    return createComputePipeline.call(this, descriptor);
  };

  return (directory) => {
    mkdirSync(join(directory, "wgsl"), { recursive: true });
    modules.forEach((code, index) => writeFileSync(join(directory, "wgsl", index + ".wgsl"), code));
    writeFileSync(join(directory, "pipelines.json"), JSON.stringify(pipelines, null, 2));
  };
}
