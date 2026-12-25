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
  /** The player pressed something after the first picture. Mark what the page makes for the first time from now on. */
  pressed(): void;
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
  let later: true | undefined;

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
    recording.pipelines[key] = later ? { ...entry, later } : entry;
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
    pressed() {
      later = true;
    },
    save() {
      if (!changed) return;
      changed = false;
      writeFileSync(file + ".tmp", JSON.stringify(recording));
      renameSync(file + ".tmp", file);
    },
    counts: () => ({ pipelines: Object.keys(recording.pipelines).length, skipped }),
  };
}

type Creator = { render(descriptor: never): unknown; compute(descriptor: never): unknown };

/** Makes the objects of a recorded descriptor again, and shares those that repeat. */
function rebuilder(device: GPUDevice, recording: Recording) {
  const modules = new Map<string, GPUShaderModule>();
  const layouts = new Map<string, GPUBindGroupLayout>();
  const once = <T>(cache: Map<string, T>, key: string, create: () => T): T => {
    let value = cache.get(key);
    if (value === undefined) cache.set(key, (value = create()));
    return value;
  };
  return ({ kind, layout, descriptor }: PipelineRecord, create: Creator): unknown => {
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
    return kind === "render" ? create.render(full as never) : create.compute(full as never);
  };
}

const describeFailure = (key: string, error: unknown) =>
  `${key.slice(0, 12)}: ${error instanceof Error ? error.message.trim().split("\n").at(-1)!.trim() : "unknown error"}`;

/**
 * Create every recorded pipeline on `device`, so that a build compiles it.
 * Returns why each one that failed did. A failure is not an error of the page:
 * the game may have changed, or this GPU may lack a feature.
 */
export async function replayPipelines(device: GPUDevice, recording: Recording): Promise<string[]> {
  const failures: string[] = [];
  const rebuild = rebuilder(device, recording);
  for (const [key, record] of Object.entries(recording.pipelines)) {
    device.pushErrorScope("validation");
    let failure: unknown;
    try {
      rebuild(record, {
        render: (descriptor) => device.createRenderPipeline(descriptor),
        compute: (descriptor) => device.createComputePipeline(descriptor),
      });
    } catch (error) {
      failure = error;
    }
    failure ??= await device.popErrorScope();
    if (failure) failures.push(describeFailure(key, failure));
  }
  return failures;
}

/**
 * The same on other threads, for a player's machine. `onDone` is called for
 * each pipeline, also for one that failed: the game then makes it as usual.
 */
export async function precachePipelines(
  device: GPUDevice,
  recording: Recording,
  onDone: () => void,
): Promise<string[]> {
  const failures: string[] = [];
  const rebuild = rebuilder(device, recording);
  const pending: Promise<unknown>[] = [];
  let slice = performance.now();
  for (const [key, record] of Object.entries(recording.pipelines)) {
    // Parsing WGSL happens on this thread, so let the window draw in between.
    if (performance.now() - slice > 6) {
      await new Promise((next) => setImmediate(next));
      slice = performance.now();
    }
    try {
      const pipeline = rebuild(record, {
        render: (descriptor) => device.createRenderPipelineAsync(descriptor),
        compute: (descriptor) => device.createComputePipelineAsync(descriptor),
      }) as Promise<unknown>;
      pending.push(
        pipeline.catch((error) => failures.push(describeFailure(key, error))).finally(onDone),
      );
    } catch (error) {
      failures.push(describeFailure(key, error));
      onDone();
    }
  }
  await Promise.all(pending);
  return failures;
}
