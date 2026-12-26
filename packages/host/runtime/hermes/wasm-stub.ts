// A stub stands for a WebAssembly module that is linked into the app. It is itself a valid module,
// with one custom section: the hash and the length of the module that it stands for.
const magic = [0, 97, 115, 109, 1, 0, 0, 0];
/** A custom section of 26 bytes, whose name has 4: "hylo". */
const section = [0, 26, 4, 104, 121, 108, 111];
const head = [...magic, ...section];
/** 35 bytes and one more, so that its base64 has no "=". */
const size = head.length + 16 + 4 + 1;

/** The stub for a module, of the hash of wasm-build.ts. */
export function stubOf(hash: string, length: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(head);
  for (let i = 0; i < 16; i++) bytes[head.length + i] = hash.charCodeAt(i);
  new DataView(bytes.buffer).setUint32(head.length + 16, length, true);
  return bytes;
}

/** The module that a stub stands for, or undefined for other bytes. */
export function readStub(bytes: Uint8Array): { hash: string; length: number } | undefined {
  if (bytes.length !== size || head.some((byte, i) => bytes[i] !== byte)) return undefined;
  const at = head.length;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    hash: String.fromCharCode(...bytes.subarray(at, at + 16)),
    length: view.getUint32(at + 16, true),
  };
}
