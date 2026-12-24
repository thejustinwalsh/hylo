// wgpu-bun packs a pipeline descriptor into native memory with modules that
// its package.json does not export. Whoever starts the host finds those files
// and passes them in: compile.ts by path for an app, wgpu-source.ts for a run
// from source.
import type { Pointer } from "../runtime/bun.ts";

export interface WgpuInternals {
  Arena: new () => object;
  packComputePipelineDescriptor(arena: object, descriptor: GPUComputePipelineDescriptor): Pointer;
  packRenderPipelineDescriptor(arena: object, descriptor: GPURenderPipelineDescriptor): Pointer;
}

let provided: WgpuInternals | undefined;

export function provideWgpuInternals(internals: WgpuInternals): void {
  provided = internals;
}

export function wgpuInternals(): WgpuInternals {
  if (!provided) throw new Error("Call provideWgpuInternals before the host makes a pipeline");
  return provided;
}
