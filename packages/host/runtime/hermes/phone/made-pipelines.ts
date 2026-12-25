// Pipelines that a device made before the page asks for them.
import { toJson, type Json, type Recording } from "../../../../bundler/src/recordings.ts";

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

/**
 * Makes the recorded pipelines on the page's device with `precache`. The device then gives
 * each of them to the page in place of a new one with the same descriptor.
 */
export async function handOut(
  device: GPUDevice,
  recording: Recording,
  precache: (device: GPUDevice, recording: Recording) => Promise<unknown>,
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

  const wrapped: (() => void)[] = [];
  for (const kind of ["Render", "Compute"]) {
    const create = original(`create${kind}Pipeline`);
    const createAsync = original(`create${kind}PipelineAsync`);
    // For the recorded ones, while precache runs.
    own[`create${kind}PipelineAsync`] = async (descriptor) => {
      const key = keyOf(descriptor);
      const pipeline = await createAsync(descriptor);
      if (key) made.set(key, pipeline);
      return pipeline;
    };
    /** Each only once: a page may not share the layout of two pipelines that have "auto". */
    const take = (descriptor: Fields) => {
      if (!made.size) return;
      const key = keyOf(descriptor);
      const pipeline = key === undefined ? undefined : made.get(key);
      if (!pipeline) return;
      made.delete(key!);
      pipeline.label = descriptor.label ?? "";
      return pipeline;
    };
    wrapped.push(() => {
      own[`create${kind}Pipeline`] = (descriptor) => take(descriptor) ?? create(descriptor);
      own[`create${kind}PipelineAsync`] = async (descriptor) =>
        take(descriptor) ?? createAsync(descriptor);
    });
  }
  // One that fails is not an error of the page, which then makes it as usual.
  await precache(device, recording);
  for (const wrap of wrapped) wrap();
}
