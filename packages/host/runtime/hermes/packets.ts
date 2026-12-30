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
  const live = new WeakMap<object, { key: number; device: object }>();
  // wgpu-bun releases a pass at end() but leaves its handle set. A null
  // owner marks that handle unusable, including during callbacks from end().
  const owners = new WeakMap<object, object | null>();
  let device: object | undefined;
  let playing = false;
  const proto = types.GPURenderPassEncoder!.prototype;
  const direct = proto as unknown as Pass;
  const { setPipeline, setBindGroup, setVertexBuffer, setIndexBuffer, draw, drawIndexed, end } =
    direct;
  let current: Pass | undefined;
  const play = api.hylo_packets_play!;
  const writer = new RenderPassWriter(
    (words, resources) => {
      playing = true;
      try {
        if (!play(registry, current!.handle, words, words.length, keys, resources.length))
          throw new Error("Invalid render pass packet or expired GPU resource");
      } finally {
        playing = false;
      }
    },
    {
      setPipeline(p) {
        setPipeline.call(current!, p);
      },
      setBindGroup(...args) {
        setBindGroup.apply(current!, args);
      },
      setVertexBuffer(...args) {
        setVertexBuffer.apply(current!, args);
      },
      setIndexBuffer(...args) {
        setIndexBuffer.apply(current!, args);
      },
      draw(...args) {
        draw.apply(current!, args);
      },
      drawIndexed(...args) {
        drawIndexed.apply(current!, args);
      },
      end() {
        end.call(current!);
      },
    },
    (resource, at) => {
      const binding = live.get(resource);
      if (!binding) return false;
      if (!binding.key) throw new TypeError("A released GPU resource cannot be recorded");
      // Route cross-device errors through the original WebGPU call.
      if (binding.device !== device) return false;
      keys[at] = binding.key;
      return true;
    },
  );
  function flush() {
    if (!current) return;
    try {
      writer.flush();
    } finally {
      current = undefined;
      device = undefined;
    }
  }
  observeBindings({
    bind(object, handle, owner) {
      if (!owner) return 0;
      if (object instanceof types.GPUCommandEncoder!) {
        owners.set(object, owner);
        return 0;
      }
      const kind =
        object instanceof types.GPURenderPipeline!
          ? 1
          : object instanceof types.GPUBindGroup!
          ? 2
          : object instanceof types.GPUBuffer!
          ? 3
          : 0;
      if (!kind) return 0;
      const key = api!.hylo_packets_bind!(registry, kind, handle) as number;
      if (key) live.set(object, { key, device: owner });
      return key;
    },
    unbind(key, released) {
      const binding = released && live.get(released);
      if (binding) binding.key = 0;
      try {
        flush();
      } finally {
        api!.hylo_packets_unbind!(registry, key);
      }
    },
  });
  function openOwner(pass: Pass) {
    const owner = owners.get(pass);
    if (owner === null) throw new TypeError("The render pass has ended");
    return owner;
  }
  function select(pass: Pass) {
    if (current !== pass) {
      const owner = openOwner(pass);
      flush();
      current = pass;
      device = owner;
    }
    return writer;
  }
  // Keep the hot methods positional. Building rest arrays here costs more
  // than the short WebGPU calls they replace.
  Object.assign(proto, {
    setPipeline(this: Pass, pipeline: object) {
      select(this).setPipeline(pipeline);
    },
    setBindGroup(
      this: Pass,
      slot: number,
      group: object | null,
      offsets?: Iterable<number>,
      first?: number,
      length?: number,
    ) {
      // Iterating or coercing offsets can draw, release the group or end the
      // pass. Do that before selecting the pass and validating its resources.
      if (offsets != null) {
        openOwner(this);
        offsets = Uint32Array.from(offsets);
      }
      select(this).setBindGroup(slot, group, offsets, first, length);
    },
    setVertexBuffer(
      this: Pass,
      slot: number,
      buffer: object | null,
      offset?: number,
      size?: number,
    ) {
      select(this).setVertexBuffer(slot, buffer, offset, size);
    },
    setIndexBuffer(
      this: Pass,
      buffer: object,
      format: "uint16" | "uint32",
      offset?: number,
      size?: number,
    ) {
      select(this).setIndexBuffer(buffer, format, offset, size);
    },
    draw(this: Pass, count: number, instances?: number, first?: number, instance?: number) {
      select(this).draw(count, instances, first, instance);
    },
    drawIndexed(
      this: Pass,
      count: number,
      instances?: number,
      first?: number,
      base?: number,
      instance?: number,
    ) {
      select(this).drawIndexed(count, instances, first, base, instance);
    },
  });
  function barriers(name: string, methods: string[]) {
    const owner = types[name]!.prototype;
    for (const method of methods) {
      const call = owner[method];
      if (!call) continue;
      owner[method] = function (...args) {
        if (owner === proto) openOwner(this);
        flush();
        return call.apply(this, args);
      };
    }
  }
  // Returning from a native call may synchronously deliver an uncaptured
  // validation error. User listeners must never mutate borrowed packet storage.
  const gpu = types.GPUDevice!.prototype;
  const report = gpu.handleUncapturedError!;
  gpu.handleUncapturedError = function (...args) {
    if (playing) queueMicrotask(() => report.apply(this, args));
    else report.apply(this, args);
  };
  const command = types.GPUCommandEncoder!.prototype;
  const begin = command.beginRenderPass!;
  command.beginRenderPass = function (...args) {
    flush();
    const pass = begin.apply(this, args);
    const owner = owners.get(this);
    if (owner) owners.set(pass, owner);
    return pass;
  };
  proto.end = function () {
    openOwner(this);
    owners.set(this, null);
    try {
      flush();
    } finally {
      end.call(this);
    }
  };
  barriers("GPURenderPassEncoder", ["setViewport", "setScissorRect", "setBlendConstant"]);
  barriers("GPUCommandEncoder", ["beginComputePass", "finish"]);
  barriers("GPUDevice", ["pushErrorScope", "popErrorScope", "destroy"]);
  barriers("GPUQueue", ["submit"]);
  barriers("GPUBuffer", ["mapAsync", "destroy"]);
  barriers("GPUTexture", ["destroy"]);
  onEnd(() => {
    observeBindings(undefined);
    api.hylo_packets_close!(registry);
  });
}
