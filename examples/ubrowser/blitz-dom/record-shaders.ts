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
  // A build creates recorded pipelines again after the page did, so list each once.
  const modules: string[] = [];
  const known = new Map<string, number>();
  const indexes = new WeakMap<object, number>();
  const pipelines = new Set<string>();
  const stage = (value: Stage) =>
    value && { module: indexes.get(value.module), entryPoint: value.entryPoint };

  const createShaderModule = device.createShaderModule!;
  device.createShaderModule = function (descriptor: never) {
    const module = createShaderModule.call(this, descriptor) as object;
    const { code } = descriptor as { code: string };
    if (!known.has(code)) known.set(code, modules.push(code) - 1);
    indexes.set(module, known.get(code)!);
    return module;
  };
  const createRenderPipeline = device.createRenderPipeline!;
  device.createRenderPipeline = function (descriptor: never) {
    const { vertex, fragment, primitive, depthStencil, multisample } =
      descriptor as GPURenderPipelineDescriptor;
    pipelines.add(
      JSON.stringify({
        kind: "render",
        vertex: stage(vertex),
        fragment: stage(fragment),
        vertexBuffers: [...(vertex.buffers ?? [])].length,
        targets: [...(fragment?.targets ?? [])].map((target) => target?.format),
        topology: primitive?.topology,
        depthFormat: depthStencil?.format,
        samples: multisample?.count,
      }),
    );
    return createRenderPipeline.call(this, descriptor);
  };
  const createComputePipeline = device.createComputePipeline!;
  device.createComputePipeline = function (descriptor: never) {
    const { compute } = descriptor as GPUComputePipelineDescriptor;
    pipelines.add(JSON.stringify({ kind: "compute", compute: stage(compute) }));
    return createComputePipeline.call(this, descriptor);
  };

  return (directory) => {
    mkdirSync(join(directory, "wgsl"), { recursive: true });
    modules.forEach((code, index) => writeFileSync(join(directory, "wgsl", index + ".wgsl"), code));
    writeFileSync(
      join(directory, "pipelines.json"),
      JSON.stringify(
        [...pipelines].map((text) => JSON.parse(text) as object),
        null,
        2,
      ),
    );
  };
}
