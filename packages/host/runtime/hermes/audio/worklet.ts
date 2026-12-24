// node-web-audio-api's AudioWorklet.js. The package runs worklets in Node's worker
// threads, and Hylo on Hermes has no workers yet.
import {
  kCheckProcessorsCreated,
  kPrivateConstructor,
  kWorkletRelease,
  // @ts-expect-error The package has no types for its own parts.
} from "node-web-audio-api/js/lib/symbols.js";

export class AudioWorklet {
  constructor(options?: Record<symbol, unknown>) {
    if (options?.[kPrivateConstructor] !== true) throw new TypeError("Illegal constructor");
  }
  async addModule(): Promise<void> {
    throw new DOMException("Hylo on Hermes has no AudioWorklet", "NotSupportedError");
  }
  async [kCheckProcessorsCreated](): Promise<void> {}
  async [kWorkletRelease](): Promise<void> {}
}
