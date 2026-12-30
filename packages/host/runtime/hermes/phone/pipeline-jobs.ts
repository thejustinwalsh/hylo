// Pipelines that the threads of window-phone.c make. webgpu/async-pipelines.ts does the same for
// a page, but there the page's loop starts each one and sees its end. These go on while a script
// runs, and the page can wait for one.
import type { Pointer } from "bun:ffi";
import { openLibrary } from "../../bun.ts";
import { globals } from "../../../webgpu/binding.ts";
import { windowLibrary } from "../../../webgpu/host-paths.ts";
import { releaseWhenUnused } from "../../../webgpu/release-objects.ts";
import { wgpuInternals } from "../../../webgpu/wgpu-internals.ts";
import { pipelineSymbols } from "../../../webgpu/window-symbols.ts";
import { phone } from "./app.ts";
import type { StartJob } from "./made-pipelines.ts";

type Pipeline = GPURenderPipeline | GPUComputePipeline;

/** So many at a time, or the page's own pipelines wait behind these. */
const LATER = 2;

let native: ReturnType<typeof openLibrary<typeof pipelineSymbols>> | undefined;

export const startPipeline: StartJob = (device, descriptor, compute) => {
  native ??= openLibrary(windowLibrary(), pipelineSymbols);
  const { hylo_pipeline_start, hylo_pipeline_error, hylo_pipeline_take } = native;
  const { Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor } = wgpuInternals();
  const arena = new Arena();
  const packed = compute
    ? packComputePipelineDescriptor(arena, descriptor as GPUComputePipelineDescriptor)
    : packRenderPipelineDescriptor(arena, descriptor as GPURenderPipelineDescriptor);
  const { handle } = device as unknown as { handle: Pointer };
  phone.hylo_phone_jobs_later(LATER);
  const job = hylo_pipeline_start(handle, packed as never, compute) as Pointer;
  phone.hylo_phone_jobs_later(0);
  // The native descriptor points into the arena and at the descriptor's objects.
  const keep: unknown[] = [arena, descriptor];
  return {
    take() {
      phone.hylo_phone_pipeline_now(job as never);
      keep.length = 0;
      const failed = String(hylo_pipeline_error(job as never)) !== "";
      const result = hylo_pipeline_take(job as never) as Pointer | null;
      if (!result) return;
      const Class = (compute
        ? globals.GPUComputePipeline
        : globals.GPURenderPipeline) as unknown as new (handle: Pointer) => Pipeline;
      const pipeline = new Class(result);
      if (!failed) return releaseWhenUnused(pipeline, device);
      (pipeline as unknown as { release(): void }).release();
    },
  };
};
