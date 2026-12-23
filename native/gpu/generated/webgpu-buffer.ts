// Generated from @webref/idl 3.88.1 webgpu.idl (SHA-256 6b2e44269d600420a8b1edcb8f446ea37b958c7fdb68b72edb5de54e19dd155d) by native/gpu/webidl/generate.mjs. Do not edit.

export const GPUBufferUsage = Object.freeze({
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
  QUERY_RESOLVE: 0x0200,
});
export const GPUMapMode = Object.freeze({
  READ: 0x0001,
  WRITE: 0x0002,
});
export const WEBGPU_BUFFER_USAGE_MASK = 0x03ff;

export interface WebGPUBufferDescriptor {
  label?: string;
  size: number;
  usage: number;
  mappedAtCreation?: boolean;
}

export interface EncodedBufferDescriptor {
  label: string;
  size: bigint;
  usage: number;
  mappedAtCreation: boolean;
}

/** Strict safe subset of WebIDL conversion for the first native buffer ABI. */
export function encodeBufferDescriptor(descriptor: WebGPUBufferDescriptor): EncodedBufferDescriptor {
  if (descriptor === null || typeof descriptor !== "object") throw new TypeError("GPUBufferDescriptor must be an object");
  const label = descriptor.label;
  const size = descriptor.size;
  const usage = descriptor.usage;
  const mappedAtCreation = descriptor.mappedAtCreation;
  if (label !== undefined && typeof label !== "string") throw new TypeError("GPUBufferDescriptor.label must be a string");
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError("GPUBufferDescriptor.size must be a nonnegative safe integer");
  if (!Number.isInteger(usage) || usage < 0 || usage > 0xffffffff || (usage & ~WEBGPU_BUFFER_USAGE_MASK) !== 0) {
    throw new RangeError("GPUBufferDescriptor.usage has invalid flags");
  }
  if (mappedAtCreation !== undefined && typeof mappedAtCreation !== "boolean") throw new TypeError("GPUBufferDescriptor.mappedAtCreation must be a boolean");
  return {
    label: (label ?? "").toWellFormed(),
    size: BigInt(size),
    usage,
    mappedAtCreation: mappedAtCreation ?? false,
  };
}
