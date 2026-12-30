import { dlopen, ptr, type Pointer } from "bun:ffi";
import { CAPACITY, RenderPassWriter, type SlowPass } from "./writer.ts";
const lib = dlopen(import.meta.dir + "/../.reports/packets/metal.dylib", {
  new_registry: { args: [], returns: "ptr" },
  register_object: { args: ["ptr", "u32", "ptr"], returns: "i32" },
  play_registered: { args: ["ptr", "ptr", "ptr", "usize", "ptr", "usize"], returns: "i32" },
  drop_registry: { args: ["ptr"], returns: "void" },
}).symbols;

type ResourceTypes = { 1: GPURenderPipeline; 2: GPUBindGroup; 3: GPUBuffer; 4: GPUBuffer };
type NativePass = SlowPass & { readonly handle: Pointer };
// One host-owned resource set and one open pass at a time.
// Only call from the trusted host that created the resources and pass.
export function createPacketHost() {
  let registry = lib.new_registry();
  if (!registry) throw Error("Could not allocate resource registry");
  const map = new WeakMap<object, number>();
  const ids = new Uint32Array(CAPACITY);
  let current: NativePass | null = null;
  function pass() {
    if (!current) throw Error("No active pass");
    return current;
  }
  let calls = 0;
  const slow: SlowPass = {
    setPipeline(p) {
      pass().setPipeline(p);
    },
    setBindGroup(...args) {
      pass().setBindGroup(...args);
    },
    setVertexBuffer(...args) {
      pass().setVertexBuffer(...args);
    },
    setIndexBuffer(...args) {
      pass().setIndexBuffer(...args);
    },
    draw(...args) {
      pass().draw(...args);
    },
    drawIndexed(...args) {
      pass().drawIndexed(...args);
    },
    end() {
      const ending = pass();
      current = null;
      ending.end();
    },
  };
  const writer = new RenderPassWriter((words, resources) => {
    if (!current || !registry) throw Error("No active pass");
    for (let i = 0; i < resources.length; i++) {
      const id = map.get(resources[i]!);
      if (id === undefined) throw Error("Resource is not registered");
      ids[i] = id;
    }
    if (
      !lib.play_registered(
        registry,
        current.handle,
        ptr(words),
        words.length,
        ptr(ids),
        resources.length
      )
    )
      throw Error("Invalid packet");
    calls++;
  }, slow);
  return {
    register<K extends keyof ResourceTypes>(kind: K, object: ResourceTypes[K]): ResourceTypes[K] {
      if (!registry || current || map.has(object)) throw Error("Unexpected registration");
      const id = lib.register_object(
        registry,
        kind,
        (object as unknown as { handle: Pointer }).handle
      );
      if (id < 0) throw Error("Resource registration failed");
      map.set(object, id);
      return object;
    },
    start(pass: GPURenderPassEncoder) {
      if (!registry || current) throw Error("Unexpected pass");
      current = pass as unknown as NativePass;
      return writer;
    },
    get calls() {
      return calls;
    },
    close() {
      if (current) throw Error("Pass still recording");
      if (registry) lib.drop_registry(registry);
      registry = null;
    },
  };
}
