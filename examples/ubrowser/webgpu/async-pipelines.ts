// Real createRenderPipelineAsync and createComputePipelineAsync. wgpu-native has
// none, so wgpu-bun makes the pipeline before it returns the promise. Here the
// window library makes it on another thread.
import { dlopen, CString, type Pointer } from "bun:ffi";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { globals } from "./binding.ts";
import { libraryDirectory } from "./host-paths.ts";
import { Arena } from "./node_modules/wgpu-bun/src/desc/build.ts";
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from "./node_modules/wgpu-bun/src/desc/pipeline.ts";

type Pipeline = GPURenderPipeline | GPUComputePipeline;
type Constructor = new (handle: Pointer, label?: string) => Pipeline;
type Descriptor = GPURenderPipelineDescriptor | GPUComputePipelineDescriptor;

interface Job {
  start(): Pointer;
  // The native descriptor points into the arena and at the descriptor's objects.
  readonly keep: unknown[];
  pointer?: Pointer;
  finish(pointer: Pointer): void;
}

/** wgpu-bun only has an empty class of this name. */
export class GPUPipelineError extends DOMException {
  readonly reason: GPUPipelineErrorReason;
  constructor(message: string, { reason }: { reason: GPUPipelineErrorReason }) {
    super(message, "GPUPipelineError");
    this.reason = reason;
  }
}

/** Install once, before a page asks for a pipeline. */
export function installAsyncPipelines(): void {
  const { symbols: native } = dlopen(join(libraryDirectory, "libhylo_webgpu_window.dylib"), {
    hylo_pipeline_start: { args: ["ptr", "ptr", "bool"], returns: "ptr" },
    hylo_pipeline_done: { args: ["ptr"], returns: "bool" },
    hylo_pipeline_error: { args: ["ptr"], returns: "ptr" },
    hylo_pipeline_take: { args: ["ptr"], returns: "ptr" },
  });
  const limit = Math.max(2, availableParallelism() - 2);
  const waiting: Job[] = [];
  const running = new Set<Job>();

  function poll() {
    for (const job of running) {
      if (!native.hylo_pipeline_done(job.pointer!)) continue;
      running.delete(job);
      job.finish(job.pointer!);
    }
    while (running.size < limit && waiting.length) {
      const job = waiting.shift()!;
      job.pointer = job.start();
      running.add(job);
    }
    if (running.size) setTimeout(poll, 1);
  }

  const create = (device: GPUDevice, descriptor: Descriptor, compute: boolean) =>
    new Promise<Pipeline>((resolve, reject) => {
      // Pack now, because the caller can change the descriptor after the call.
      const arena = new Arena();
      const packed = compute
        ? packComputePipelineDescriptor(arena, descriptor as GPUComputePipelineDescriptor)
        : packRenderPipelineDescriptor(arena, descriptor as GPURenderPipelineDescriptor);
      const { handle } = device as unknown as { handle: Pointer };
      const { layout } = descriptor;
      const stages = compute
        ? [(descriptor as GPUComputePipelineDescriptor).compute.module]
        : [
            (descriptor as GPURenderPipelineDescriptor).vertex.module,
            (descriptor as GPURenderPipelineDescriptor).fragment?.module,
          ];
      const { label } = descriptor;
      waiting.push({
        keep: [arena, device, layout, stages],
        start: () => native.hylo_pipeline_start(handle, packed as Pointer, compute) as Pointer,
        finish(pointer) {
          const message = new CString(native.hylo_pipeline_error(pointer) as Pointer).toString();
          const Class = (compute
            ? globals.GPUComputePipeline
            : globals.GPURenderPipeline) as unknown as Constructor;
          const result = native.hylo_pipeline_take(pointer) as Pointer | null;
          const pipeline = result ? new Class(result, label) : undefined;
          if (pipeline && !message) return resolve(pipeline);
          (pipeline as unknown as { release(): void } | undefined)?.release();
          reject(
            new GPUPipelineError(message || "The pipeline could not be made", {
              reason: "validation",
            }),
          );
        },
      });
      // Let the calls of this turn join the same batch.
      if (running.size === 0 && waiting.length === 1) queueMicrotask(poll);
    });

  const prototype = globals.GPUDevice.prototype as unknown as GPUDevice;
  prototype.createRenderPipelineAsync = function (this: GPUDevice, descriptor) {
    return create(this, descriptor, false) as Promise<GPURenderPipeline>;
  };
  prototype.createComputePipelineAsync = function (this: GPUDevice, descriptor) {
    return create(this, descriptor, true) as Promise<GPUComputePipeline>;
  };
}
