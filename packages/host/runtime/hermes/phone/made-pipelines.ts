// Pipelines that a device made before the page asks for them.
import {
  toJson,
  type Json,
  type PipelineRecord,
  type Recording,
} from "../../../../bundler/src/recordings.ts";

type Fields = Record<string, any>;
const stages = ["vertex", "fragment", "compute"] as const;

/**
 * A recording is from a computer, where the window is often bgra8unorm. Android's is not, and
 * a pipeline that draws to the window has its format.
 */
export function forWindow(recording: Recording, format: string): Recording {
  if (format === "bgra8unorm") return recording;
  const pipelines: Record<string, Recording["pipelines"][string]> = {};
  for (const [key, record] of Object.entries(recording.pipelines)) {
    const fragment = record.descriptor.fragment as { targets?: Json[] } | undefined;
    const targets = fragment?.targets?.map((target) =>
      (target as Fields | null)?.format === "bgra8unorm"
        ? { ...(target as Fields), format }
        : target,
    );
    pipelines[key] = targets
      ? { ...record, descriptor: { ...record.descriptor, fragment: { ...fragment, targets } } }
      : record;
  }
  return { ...recording, pipelines };
}

/** A mark on what the recorded page first used after its first picture. */
type Marked = PipelineRecord & { readonly later?: boolean };

/** The recording in two parts: what the page's first picture needs, and the rest. */
export function split(recording: Recording): [first: Recording, later: Recording] {
  const entries = Object.entries(recording.pipelines);
  const part = (later: boolean): Recording => ({
    ...recording,
    pipelines: Object.fromEntries(entries.filter(([, each]) => !!(each as Marked).later === later)),
  });
  return [part(false), part(true)];
}

/** A pipeline that another thread makes. */
export interface Job {
  /** Waits for the end. Nothing if the pipeline could not be made. */
  take(): GPURenderPipeline | GPUComputePipeline | undefined;
}
export type StartJob = (device: GPUDevice, descriptor: object, compute: boolean) => Job;

/**
 * Makes the recorded pipelines on the page's device. The device then gives each of them to the
 * page in place of a new one with the same descriptor. It waits only for those of the first
 * picture, which `precache` makes. The others start at once, because the threads have nothing
 * else to do while the page's script runs. A page that needs one before its end waits for it.
 */
export async function handOut(
  device: GPUDevice,
  recording: Recording,
  precache: (device: GPUDevice, recording: Recording, later: boolean) => Promise<unknown>,
  start: StartJob,
): Promise<void> {
  const made = new Map<string, GPURenderPipeline | GPUComputePipeline>();
  const codes = new Map<string, number>();
  const modules = new WeakMap<object, number>();
  const groups = new WeakMap<object, Json>();
  const layouts = new WeakMap<object, Json[]>();
  const own = device as unknown as Record<string, (descriptor: any) => any>;
  const original = (name: string) => own[name]!.bind(device);

  const createShaderModule = original("createShaderModule");
  own.createShaderModule = (descriptor) => {
    const module = createShaderModule(descriptor);
    let code = codes.get(descriptor.code);
    if (code === undefined) codes.set(descriptor.code, (code = codes.size));
    modules.set(module, code);
    return module;
  };
  const createBindGroupLayout = original("createBindGroupLayout");
  own.createBindGroupLayout = (descriptor) => {
    const layout = createBindGroupLayout(descriptor);
    groups.set(layout, toJson(descriptor));
    return layout;
  };
  const createPipelineLayout = original("createPipelineLayout");
  own.createPipelineLayout = (descriptor) => {
    const layout = createPipelineLayout(descriptor);
    const each = Array.from(descriptor.bindGroupLayouts as Iterable<object | null>, (group) =>
      group ? groups.get(group) : null,
    );
    // A layout taken from another pipeline has no descriptor to compare.
    if (each.every((group) => group !== undefined)) layouts.set(layout, each as Json[]);
    return layout;
  };
  const keyOf = (descriptor: Fields): string | undefined => {
    const { layout, ...rest } = descriptor;
    const bindings = layout === "auto" ? layout : layouts.get(layout);
    if (!bindings) return;
    for (const name of stages) {
      if (!rest[name]) continue;
      const code = modules.get(rest[name].module);
      if (code === undefined) return;
      rest[name] = { ...rest[name], module: code };
    }
    return JSON.stringify([bindings, toJson(rest)]);
  };

  // What `precache` gets in place of the device. The page never sees these functions.
  const jobs = new Map<string, Job>();
  const maker: Record<string, unknown> = {
    createShaderModule: own.createShaderModule,
    createBindGroupLayout: own.createBindGroupLayout,
    createPipelineLayout: own.createPipelineLayout,
  };
  const lateMaker = { ...maker };
  for (const kind of ["Render", "Compute"]) {
    const create = original(`create${kind}Pipeline`);
    const createAsync = original(`create${kind}PipelineAsync`);
    maker[`create${kind}PipelineAsync`] = async (descriptor: Fields) => {
      const key = keyOf(descriptor);
      const pipeline = await createAsync(descriptor);
      if (key) made.set(key, pipeline);
      return pipeline;
    };
    lateMaker[`create${kind}PipelineAsync`] = async (descriptor: Fields) => {
      const key = keyOf(descriptor);
      if (key) jobs.set(key, start(device, descriptor, kind === "Compute"));
    };
    /** Each only once: a page may not share the layout of two pipelines that have "auto". */
    const take = (descriptor: Fields) => {
      if (!made.size && !jobs.size) return;
      const key = keyOf(descriptor);
      if (key === undefined) return;
      const pipeline = made.get(key) ?? jobs.get(key)?.take();
      made.delete(key);
      jobs.delete(key);
      if (pipeline) pipeline.label = descriptor.label ?? "";
      return pipeline;
    };
    own[`create${kind}Pipeline`] = (descriptor) => take(descriptor) ?? create(descriptor);
    own[`create${kind}PipelineAsync`] = async (descriptor) =>
      take(descriptor) ?? createAsync(descriptor);
  }
  const [first, later] = split(recording);
  // One that fails is not an error of the page, which then makes it as usual.
  await precache(maker as unknown as GPUDevice, first, false);
  await precache(lateMaker as unknown as GPUDevice, later, true);
}
