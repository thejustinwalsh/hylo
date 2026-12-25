// wgpu-bun gives a GPU object back only when a script destroys it, and WebGPU has a `destroy` for
// three kinds. So the bind groups, views, pipelines, encoders and command buffers that a script
// lets go of would stay until the program ends. bundle.ts puts `hold` into wgpu-bun's base class.
import { onEnd } from "./native.ts";

interface Held {
  readonly handle: unknown;
  releaseNative(): void;
}
const all = new Set<Held>();
const registry = new FinalizationRegistry<Held>((held) => {
  all.delete(held);
  held.releaseNative();
});

/** Release the handle with its object, or with the page. */
export function hold(owner: object, handle: unknown, releaseNative: () => void): Held {
  const held = { handle, releaseNative };
  all.add(held);
  registry.register(owner, held, held);
  return held;
}
/** The object released its handle itself. */
export function letGo(held: Held): void {
  all.delete(held);
  registry.unregister(held);
}
onEnd(() => {
  for (const held of all) held.releaseNative();
});
