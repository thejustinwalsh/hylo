// WebGPU objects live as long as a script can reach them. wgpu-bun frees one only
// when something calls its release(), which pages do not know, so each frame left
// its encoders, command buffers, views and bind groups behind.
import { globals } from "./binding.ts";
import type { Pointer } from "../runtime/bun.ts";

interface Resource {
  readonly handle: Pointer;
  release(): void;
}
/** A page may index live GPU resources for native packet replay. */
interface BindingObserver {
  bind(object: object, handle: Pointer, device?: object): number;
  unbind(key: number, released?: object): void;
}
let observer: BindingObserver | undefined;
export function observeBindings(next: BindingObserver | undefined): void {
  observer = next;
}
interface Held {
  readonly key?: number;
  readonly handle: Pointer;
  /** wgpu-bun's own call for this class. It reads only the handle. */
  readonly releaseNative: (this: { handle: Pointer }) => void;
}
type Method = (this: unknown, ...args: unknown[]) => unknown;

const live = new Set<Held>();
const held = Symbol("held");
/** Each handle is released once, whoever comes first. */
const letGo = (object: Held, released?: object) => {
  if (!live.delete(object)) return;
  try {
    if (object.key) observer?.unbind(object.key, released);
  } finally {
    object.releaseNative();
  }
};
// They run between two tasks, on the thread that uses the device. Each class has its own:
// unregister() goes through a whole registry in Hermes, and each frame's command buffers
// must not search among all the buffers and bind groups that a game keeps.
const registries = new Map<Held["releaseNative"], FinalizationRegistry<Held>>();
function registryOf({ releaseNative }: Held): FinalizationRegistry<Held> {
  let registry = registries.get(releaseNative);
  if (!registry) registries.set(releaseNative, (registry = new FinalizationRegistry(letGo)));
  return registry;
}

/** Release `resource` when no script can reach it any more, unless release() comes first. */
export function releaseWhenUnused<T>(resource: T, device?: object): T {
  const object = resource as Resource & { [held]?: Held };
  const { releaseNative } = object as unknown as Held;
  const own: Held = { handle: object.handle, releaseNative, key: observer?.bind(object, object.handle, device) };
  live.add(own);
  object[held] = own;
  registryOf(own).register(object, own, object);
  return resource;
}

/** Release everything that is left when a page ends. Its scripts must not run any more. */
export function releaseAllObjects(): void {
  for (const object of live) letGo(object);
}

const makers = {
  GPUDevice: [
    "createBuffer",
    "createTexture",
    "createSampler",
    "createShaderModule",
    "createBindGroupLayout",
    "createBindGroup",
    "createPipelineLayout",
    "createComputePipeline",
    "createRenderPipeline",
    "createCommandEncoder",
    "createQuerySet",
  ],
  GPUTexture: ["createView"],
  GPURenderPipeline: ["getBindGroupLayout"],
  GPUComputePipeline: ["getBindGroupLayout"],
  GPUCommandEncoder: ["finish"],
} as const;

let installed = false;

/** Install before the first device is used. */
export function installObjectRelease(): void {
  if (installed) return;
  installed = true;
  const prototype = (name: keyof typeof globals) =>
    (globals[name] as unknown as { prototype: Record<string, Method> }).prototype;

  for (const [name, methods] of Object.entries(makers))
    for (const method of methods) {
      const owner = prototype(name as keyof typeof makers);
      const make = owner[method]!;
      owner[method] = function (...args) {
        return releaseWhenUnused(make.apply(this, args), name === "GPUDevice" ? this as object : undefined);
      };
    }

  // All classes share release().
  const resource = Object.getPrototypeOf(prototype("GPUTexture")) as Record<string, Method>;
  const release = resource.release!;
  let destroying: unknown;
  resource.release = function () {
    if (this === destroying) return;
    const own = (this as { [held]?: Held })[held];
    // A surface's texture is not held here. Its context releases it.
    if (!own) return release.call(this);
    registryOf(own).unregister(this as object);
    letGo(own, this as object);
  };

  // destroy() frees the memory. wgpu-bun also released the handle, but a script can
  // still use the object, and can destroy it again.
  for (const name of ["GPUBuffer", "GPUTexture", "GPUQuerySet"] as const) {
    const owner = prototype(name);
    const destroy = owner.destroy!;
    owner.destroy = function () {
      destroying = this;
      try {
        destroy.call(this);
      } finally {
        destroying = undefined;
      }
    };
  }

  // A command buffer has no use after its submit, and holds what it recorded.
  const queue = prototype("GPUQueue");
  const submit = queue.submit!;
  const submitted = new WeakSet<object>();
  queue.submit = function (buffers) {
    const list = [...(buffers as Iterable<Resource>)];
    if (list.some((buffer) => submitted.has(buffer))) {
      // Native code would end the app here. A browser reports it and goes on.
      console.error("GPUQueue.submit: a command buffer was submitted before, so nothing is drawn");
      return;
    }
    submit.call(this, list);
    for (const buffer of list) {
      submitted.add(buffer);
      buffer.release();
    }
  };
}
