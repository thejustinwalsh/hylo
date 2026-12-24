// Records the pipelines that a page creates, and creates recorded ones again.
import { renameSync, writeFileSync } from "node:fs";
import {
  emptyRecording,
  hash,
  pipelineKey,
  toJson,
  type Json,
  type PipelineRecord,
  type Recording,
} from "../../../packages/bundler/src/recordings.ts";
import { globals } from "../webgpu/binding.ts";

type Method = (this: object, descriptor: never) => unknown;
type Fields = Record<string, unknown>;

export interface PipelineRecorder {
  /** Write the file if there is something new. A crash then loses little. */
  save(): void;
  counts(): { pipelines: number; skipped: number };
}

/** Install after the other patches of the binding and before the page's scripts. */
export function recordPipelines(file: string): PipelineRecorder {
  const device = (globals as unknown as Record<string, { prototype: Record<string, Method> }>)
    .GPUDevice!.prototype;
  const recording = emptyRecording();
  const modules = new WeakMap<object, string>();
  const groupLayouts = new WeakMap<object, Json>();
  const pipelineLayouts = new WeakMap<object, Json[]>();
  let skipped = 0;
  let changed = true;

  const createShaderModule = device.createShaderModule!;
  device.createShaderModule = function (descriptor: never) {
    const module = createShaderModule.call(this, descriptor) as object;
    modules.set(module, (descriptor as { code: string }).code);
    return module;
  };
  const createBindGroupLayout = device.createBindGroupLayout!;
  device.createBindGroupLayout = function (descriptor: never) {
    const layout = createBindGroupLayout.call(this, descriptor) as object;
    groupLayouts.set(layout, toJson(descriptor));
    return layout;
  };
  const createPipelineLayout = device.createPipelineLayout!;
  device.createPipelineLayout = function (descriptor: never) {
    const layout = createPipelineLayout.call(this, descriptor) as object;
    const groups = Array.from(
      (descriptor as { bindGroupLayouts: Iterable<object | null> }).bindGroupLayouts,
      (group) => (group ? groupLayouts.get(group) : null),
    );
    // A layout taken from another pipeline has no descriptor to record.
    if (groups.every((group) => group !== undefined)) pipelineLayouts.set(layout, groups as Json[]);
    return layout;
  };

  const record = (kind: PipelineRecord["kind"], source: Fields) => {
    const { layout, ...rest } = source;
    const groups = layout === "auto" ? layout : pipelineLayouts.get(layout as object);
    const used: string[] = [];
    for (const name of ["vertex", "fragment", "compute"]) {
      const stage = rest[name] as Fields | undefined;
      if (!stage) continue;
      const code = modules.get(stage.module as object);
      if (code === undefined) return void skipped++;
      used.push(code);
      rest[name] = { ...stage, module: hash(code) };
    }
    if (!groups) return void skipped++;
    const descriptor = toJson(rest) as { [key: string]: Json };
    const entry: PipelineRecord = { kind, layout: groups, descriptor };
    const key = pipelineKey(entry);
    if (Object.hasOwn(recording.pipelines, key)) return;
    recording.pipelines[key] = entry;
    for (const code of used) recording.modules[hash(code)] = code;
    changed = true;
  };
  const createRenderPipeline = device.createRenderPipeline!;
  device.createRenderPipeline = function (descriptor: never) {
    const pipeline = createRenderPipeline.call(this, descriptor);
    record("render", descriptor);
    return pipeline;
  };
  const createComputePipeline = device.createComputePipeline!;
  device.createComputePipeline = function (descriptor: never) {
    const pipeline = createComputePipeline.call(this, descriptor);
    record("compute", descriptor);
    return pipeline;
  };

  return {
    save() {
      if (!changed) return;
      changed = false;
      writeFileSync(file + ".tmp", JSON.stringify(recording));
      renameSync(file + ".tmp", file);
    },
    counts: () => ({ pipelines: Object.keys(recording.pipelines).length, skipped }),
  };
}

/**
 * Create every recorded pipeline on `device`, so that a build compiles it.
 * Returns why each one that failed did. A failure is not an error of the page:
 * the game may have changed, or this GPU may lack a feature.
 */
export async function replayPipelines(device: GPUDevice, recording: Recording): Promise<string[]> {
  const failures: string[] = [];
  const modules = new Map<string, GPUShaderModule>();
  const layouts = new Map<string, GPUBindGroupLayout>();
  const once = <T>(cache: Map<string, T>, key: string, create: () => T): T => {
    let value = cache.get(key);
    if (value === undefined) cache.set(key, (value = create()));
    return value;
  };
  for (const [key, { kind, layout, descriptor }] of Object.entries(recording.pipelines)) {
    device.pushErrorScope("validation");
    let failure: string | undefined;
    try {
      const full: Fields = { ...descriptor };
      full.layout =
        layout === "auto"
          ? layout
          : device.createPipelineLayout({
              bindGroupLayouts: layout.map(
                (group) =>
                  group &&
                  once(layouts, JSON.stringify(group), () =>
                    device.createBindGroupLayout(group as never),
                  ),
              ) as GPUBindGroupLayout[],
            });
      for (const name of ["vertex", "fragment", "compute"]) {
        const stage = descriptor[name] as { module: string } | undefined;
        if (stage)
          full[name] = {
            ...stage,
            module: once(modules, stage.module, () =>
              device.createShaderModule({ code: recording.modules[stage.module]! }),
            ),
          };
      }
      if (kind === "render") device.createRenderPipeline(full as never);
      else device.createComputePipeline(full as never);
    } catch (error) {
      failure = error instanceof Error ? error.message : "unknown error";
    }
    failure ??= (await device.popErrorScope())?.message;
    if (failure) failures.push(`${key.slice(0, 12)}: ${failure.split("\n")[0]}`);
  }
  return failures;
}
