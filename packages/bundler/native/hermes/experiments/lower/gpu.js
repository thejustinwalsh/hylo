// A WebGPU device that accepts what three.js calls. It counts draws and hashes
// the bytes written to buffers, so that two builds can be compared.
const counts = { draws: 0 };
const written = { hash: 2166136261 };
const define = (name, value) => {
  if (globalThis[name] === undefined)
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
};
const nothing = () => {};
const resource = (extra) => ({ destroy: nothing, label: "", ...extra });
const queue = {
  writeBuffer(buffer, offset, data, start = 0, size) {
    const bytes = ArrayBuffer.isView(data) ? (data.BYTES_PER_ELEMENT ?? 1) : 1;
    const base = data.buffer ?? data;
    const from = (data.byteOffset ?? 0) + start * bytes;
    const length = (size ?? (data.length ?? data.byteLength) - start) * bytes;
    if (from % 4 || length % 4) return;
    const words = new Uint32Array(base, from, length >> 2);
    // The start is enough to see a difference, and leaves the time to three.js.
    const count = Math.min(words.length, 4);
    for (let i = 0; i < count; i++) written.hash = Math.imul(written.hash ^ words[i], 16777619);
  },
  writeTexture: nothing,
  copyExternalImageToTexture: nothing,
  submit: nothing,
  onSubmittedWorkDone: () => Promise.resolve(),
};
const draw = () => void counts.draws++;
const pass = {
  setPipeline: nothing,
  setBindGroup: nothing,
  setVertexBuffer: nothing,
  setIndexBuffer: nothing,
  setViewport: nothing,
  setScissorRect: nothing,
  setStencilReference: nothing,
  setBlendConstant: nothing,
  draw,
  drawIndexed: draw,
  drawIndirect: draw,
  drawIndexedIndirect: draw,
  executeBundles: nothing,
  beginOcclusionQuery: nothing,
  endOcclusionQuery: nothing,
  dispatchWorkgroups: nothing,
  end: nothing,
  pushDebugGroup: nothing,
  popDebugGroup: nothing,
};
const encoder = {
  beginRenderPass: () => pass,
  beginComputePass: () => pass,
  finish: () => ({}),
  copyBufferToBuffer: nothing,
  copyTextureToTexture: nothing,
  copyTextureToBuffer: nothing,
  copyBufferToTexture: nothing,
  resolveQuerySet: nothing,
  clearBuffer: nothing,
};
const texture = (options = {}) =>
  resource({ width: 1280, height: 720, format: options.format, createView: () => ({}) });
const limits = {
  maxTextureDimension2D: 8192,
  maxUniformBufferBindingSize: 65536,
  maxStorageBufferBindingSize: 134217728,
  maxVertexBuffers: 8,
  maxVertexAttributes: 16,
  maxBindGroups: 4,
  maxSampledTexturesPerShaderStage: 16,
  maxComputeWorkgroupStorageSize: 16384,
  maxComputeInvocationsPerWorkgroup: 256,
  minUniformBufferOffsetAlignment: 256,
};
const device = {
  features: new Set(["core-features-and-limits"]),
  limits,
  queue,
  lost: new Promise(nothing),
  label: "",
  createBuffer({ size, mappedAtCreation }) {
    const memory = mappedAtCreation ? new ArrayBuffer(size) : null;
    return resource({
      size,
      getMappedRange: () => memory,
      unmap: nothing,
      mapAsync: () => Promise.resolve(),
    });
  },
  createTexture: texture,
  createSampler: () => ({}),
  createBindGroupLayout: () => ({}),
  createBindGroup: () => ({}),
  createPipelineLayout: () => ({}),
  createShaderModule: () => ({ getCompilationInfo: () => Promise.resolve({ messages: [] }) }),
  createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
  createRenderPipelineAsync: () => Promise.resolve({ getBindGroupLayout: () => ({}) }),
  createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
  createCommandEncoder: () => encoder,
  createRenderBundleEncoder: () => ({ ...pass, finish: () => ({}) }),
  createQuerySet: () => resource(),
  pushErrorScope: nothing,
  popErrorScope: () => Promise.resolve(null),
  addEventListener: nothing,
  removeEventListener: nothing,
  destroy: nothing,
};
const adapter = {
  features: device.features,
  limits,
  info: {},
  requestDevice: () => Promise.resolve(device),
};
const context = { configure: nothing, unconfigure: nothing, getCurrentTexture: texture };
const canvas = {
  width: 1280,
  height: 720,
  clientWidth: 1280,
  clientHeight: 720,
  style: {},
  addEventListener: nothing,
  removeEventListener: nothing,
  setAttribute: nothing,
  getContext: () => context,
};
const flags = (names) => Object.fromEntries(names.split(" ").map((name, bit) => [name, 1 << bit]));
define("GPUShaderStage", flags("VERTEX FRAGMENT COMPUTE"));
define(
  "GPUBufferUsage",
  flags("MAP_READ MAP_WRITE COPY_SRC COPY_DST INDEX VERTEX UNIFORM STORAGE INDIRECT QUERY_RESOLVE"),
);
define(
  "GPUTextureUsage",
  flags("COPY_SRC COPY_DST TEXTURE_BINDING STORAGE_BINDING RENDER_ATTACHMENT"),
);
define("GPUColorWrite", { ...flags("RED GREEN BLUE ALPHA"), ALL: 15 });
define("GPUMapMode", flags("READ WRITE"));
define("self", globalThis);
define("requestAnimationFrame", () => 0);
define("cancelAnimationFrame", nothing);
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    userAgent: "none",
    gpu: {
      requestAdapter: () => Promise.resolve(adapter),
      getPreferredCanvasFormat: () => "bgra8unorm",
    },
  },
});
define("console", {
  log: globalThis.print,
  warn: globalThis.print,
  error: globalThis.print,
  info: nothing,
});
globalThis.fakeGpu = { canvas, counts, written };
