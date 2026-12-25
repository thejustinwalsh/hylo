// The other side of transfer.ts and property.ts. It sends every buffer back with its
// address, and { echo } as it came.
// The Hermes bundle has its own bun:ffi.
import { ptr } from "bun:ffi";

const back = (buffer: ArrayBuffer, target: Pick<Worker, "postMessage">) => {
  const address = ptr(buffer);
  target.postMessage({ buffer, address, first: new Uint8Array(buffer)[0] }, [buffer]);
};
self.onmessage = ({ data, ports }: MessageEvent) => {
  if (ports.length) ports[0]!.onmessage = (event) => back(event.data, ports[0]!);
  else if (data instanceof ArrayBuffer) back(data, self as unknown as Worker);
  else self.postMessage(data && "echo" in data ? data : null);
};
