// Build render commands on the page side of the Hermes boundary. Install before
// the page obtains its first device. Older kits and ordinary kits use wgpu-bun.
import { globals } from "../../webgpu/binding.ts";
import { observeBindings } from "../../webgpu/release-objects.ts";
import { CAPACITY, RenderPassWriter, type SlowPass } from "../../webgpu/packets/writer.ts";
import { native, onEnd } from "./native.ts";

type Pass = SlowPass & { readonly handle: number };
type Class = { prototype: Record<string, (this: any, ...args: any[]) => any> };
const types = globals as unknown as Record<string, Class & (new (...args: never[]) => object)>;
let installed = false;
export function installPackets() {
  const api = native.calls;
  if (installed || !api?.hylo_packets_enabled?.()) return;
  const registry = api.hylo_packets_open!();
  if (!registry) return;
  installed = true;
  const keys = new Uint32Array(CAPACITY);
  const live = new WeakMap<object, number>();
  const proto = types.GPURenderPassEncoder!.prototype;
  const direct = proto as unknown as Pass;
  const {setPipeline, setBindGroup, setVertexBuffer, setIndexBuffer, draw, drawIndexed, end} = direct;
  let current: Pass | undefined;
  const play = api.hylo_packets_play!;
  const writer = new RenderPassWriter(
    (words, resources) => {
      if (!play(registry, current!.handle, words, words.length, keys, resources.length))
        throw new Error("Invalid render pass packet or expired GPU resource");
    },
    {
      setPipeline(p) { setPipeline.call(current!, p); },
      setBindGroup(...args) { setBindGroup.apply(current!, args); },
      setVertexBuffer(...args) { setVertexBuffer.apply(current!, args); },
      setIndexBuffer(...args) { setIndexBuffer.apply(current!, args); },
      draw(...args) { draw.apply(current!, args); },
      drawIndexed(...args) { drawIndexed.apply(current!, args); },
      end() { end.call(current!); },
    },
    (resource, at) => {
      const key = live.get(resource);
      if (!key) return false;
      keys[at] = key;
      return true;
    },
  );
  function flush() {
    if (current) writer.flush();
    current = undefined;
  }
  observeBindings({
    bind(object, handle) {
      const kind = object instanceof types.GPURenderPipeline! ? 1
        : object instanceof types.GPUBindGroup! ? 2 : object instanceof types.GPUBuffer! ? 3 : 0;
      if (!kind) return 0;
      const key = api!.hylo_packets_bind!(registry, kind, handle) as number;
      if (key) live.set(object, key);
      return key;
    },
    unbind(key) {
      try { flush(); } finally { api!.hylo_packets_unbind!(registry, key); }
    },
  });
  function select(pass: Pass) {
    if (current !== pass) {
      flush();
      current = pass;
    }
    return writer;
  }
  // Keep the hot methods positional. Building rest arrays here costs more
  // than the short WebGPU calls they replace.
  Object.assign(proto, {
    setPipeline(this: Pass, pipeline: object) { select(this).setPipeline(pipeline); },
    setBindGroup(this: Pass, slot: number, group: object | null, offsets?: Iterable<number>, first?: number, length?: number) {
      select(this).setBindGroup(slot, group, offsets, first, length);
    },
    setVertexBuffer(this: Pass, slot: number, buffer: object | null, offset?: number, size?: number) {
      select(this).setVertexBuffer(slot, buffer, offset, size);
    },
    setIndexBuffer(this: Pass, buffer: object, format: "uint16" | "uint32", offset?: number, size?: number) {
      select(this).setIndexBuffer(buffer, format, offset, size);
    },
    draw(this: Pass, count: number, instances?: number, first?: number, instance?: number) {
      select(this).draw(count, instances, first, instance);
    },
    drawIndexed(this: Pass, count: number, instances?: number, first?: number, base?: number, instance?: number) {
      select(this).drawIndexed(count, instances, first, base, instance);
    },
  });
  function barriers(name: string, methods: string[]) {
    const owner = types[name]!.prototype;
    for (const method of methods) {
      const call = owner[method];
      if (!call) continue;
      owner[method] = function (...args) {
        flush();
        return call.apply(this, args);
      };
    }
  }
  barriers("GPURenderPassEncoder", ["setViewport", "setScissorRect", "setBlendConstant", "end"]);
  barriers("GPUCommandEncoder", ["beginRenderPass", "beginComputePass", "finish"]);
  barriers("GPUDevice", ["pushErrorScope", "popErrorScope", "destroy"]);
  barriers("GPUQueue", ["submit"]);
  barriers("GPUBuffer", ["mapAsync", "destroy"]);
  barriers("GPUTexture", ["destroy"]);
  onEnd(() => {
    observeBindings(undefined);
    api.hylo_packets_close!(registry);
  });
}
