export class ResourceTooLarge extends RangeError {}

/** Count bytes after HTTP decoding as they arrive. The cache has a separate storage budget. */
export async function readResource(
  response: Response,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  let bytes = new Uint8Array(0);
  if (!reader) return bytes;
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, size);
      if (!(value instanceof Uint8Array)) {
        const error = new TypeError("The response must contain byte chunks");
        void reader.cancel(error).catch(() => {});
        throw error;
      }
      const needed = size + value.byteLength;
      if (needed > limit) {
        const error = new ResourceTooLarge(
          `The response exceeds the ${limit}-byte download limit.`,
        );
        void reader.cancel(error).catch(() => {});
        throw error;
      }
      if (needed > bytes.byteLength) {
        const grown = new Uint8Array(Math.min(limit, Math.max(needed, bytes.byteLength * 2)));
        grown.set(bytes);
        bytes = grown;
      }
      bytes.set(value, size);
      size = needed;
    }
  } finally {
    reader.releaseLock();
  }
}
