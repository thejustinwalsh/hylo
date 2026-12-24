// For a run from source: load wgpu-bun's descriptor modules from where the
// package is installed. An app has them compiled in, see wgpu-internals.ts.
import { dirname, join } from "node:path";
import { provideWgpuInternals } from "./wgpu-internals.ts";

/** The folder of wgpu-bun's sources, as seen from the host. */
export const wgpuSource = dirname(Bun.resolveSync("wgpu-bun", import.meta.dir));

const [{ Arena }, { packComputePipelineDescriptor, packRenderPipelineDescriptor }] =
  await Promise.all([
    import(join(wgpuSource, "desc/build.ts")),
    import(join(wgpuSource, "desc/pipeline.ts")),
  ]);
provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });
