// getRandomValues and randomUUID. Newer app kits also have crypto.subtle.digest for SHA-256.
import { DOMException } from "./events.ts";
import { native } from "../native.ts";

const integers = [
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  BigInt64Array,
  BigUint64Array,
];

export const crypto = {
  ...(native.sha256 && {
    subtle: {
      async digest(algorithm: AlgorithmIdentifier, data: BufferSource): Promise<ArrayBuffer> {
        const name = typeof algorithm === "string" ? algorithm : algorithm?.name;
        if (typeof name !== "string") throw new TypeError("digest needs an algorithm");
        if (name.toUpperCase() !== "SHA-256")
          throw new DOMException("Only SHA-256 is available", "NotSupportedError");
        if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data))
          throw new TypeError("digest needs an ArrayBuffer or view");
        const bytes = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);
        const buffer = bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
        return native.sha256!(buffer);
      },
    },
  }),
  getRandomValues<T extends ArrayBufferView>(array: T): T {
    if (!integers.some((type) => (array as unknown) instanceof type))
      throw new DOMException("getRandomValues needs an array of integers", "TypeMismatchError");
    const { buffer, byteOffset, byteLength } = array;
    if (byteLength > 65536)
      throw new DOMException("getRandomValues gives at most 65536 bytes", "QuotaExceededError");
    const bytes = new Uint8Array(byteLength);
    native.random(bytes.buffer);
    new Uint8Array(buffer, byteOffset, byteLength).set(bytes);
    return array;
  },
  randomUUID(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6]! & 15) | 64;
    bytes[8] = (bytes[8]! & 63) | 128;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join("-");
  },
};
