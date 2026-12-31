// What Hermes gives to worker.ts and scope.ts, with the exports of ../platform.ts.
import { getEventAttributeValue, setEventAttributeValue } from "event-target-shim";
import { ErrorEvent, EventTarget, globalTarget } from "../../runtime/hermes/apis/events.ts";
import { send, transferOf } from "./clone.ts";
import { deliverTo, MessageChannel, MessagePort, structuredClone } from "./ports.ts";
import { createImageBitmap } from "../../runtime/hermes/apis/images.ts";
import { onReport } from "../../runtime/hermes/apis/report.ts";
import { endThread, forget, threads } from "./threads.ts";

class NativeWorkerClass extends (EventTarget as unknown as typeof globalThis.EventTarget) {
  #worker = 0;
  #port = 0;
  constructor(module: string, { workerData }: { workerData?: unknown } = {}) {
    super();
    // worker.ts gives the script's address when the app has no module for it.
    if (/^[a-z]+:/i.test(module)) {
      const message = `The app has no worker for ${module}. The build names the scripts that make one at run time`;
      console.error(message);
      setTimeout(() =>
        this.dispatchEvent(
          new ErrorEvent("error", { message, cancelable: true }) as unknown as Event,
        ),
      );
      return;
    }
    // Several scripts can share a single static unit. Only the creator knows
    // which script a Blob address selected, so send its resolved entry along.
    if (module.startsWith("worker-group#")) {
      workerData = { ...(workerData as object), entry: module.slice("worker-group#".length) };
      module = "worker-group";
    }
    [this.#worker, this.#port] = threads.spawn(module, JSON.stringify(workerData ?? null));
    deliverTo(this as unknown as EventTarget, this.#port);
    threads.start(this.#port);
  }
  postMessage(value: unknown, transfer?: unknown): void {
    if (!arguments.length) throw new TypeError("postMessage needs a value");
    send(this.#port, value, transferOf(transfer));
  }
  terminate(): void {
    if (!this.#worker) return;
    threads.terminate(this.#worker);
    threads.close(this.#port);
    forget(this.#port);
    this.#worker = 0;
  }
  get onmessage() {
    return getEventAttributeValue(this as never, "message");
  }
  set onmessage(listener) {
    setEventAttributeValue(this as never, "message", listener as never);
  }
  get onmessageerror() {
    return getEventAttributeValue(this as never, "messageerror");
  }
  set onmessageerror(listener) {
    setEventAttributeValue(this as never, "messageerror", listener as never);
  }
  get onerror() {
    return getEventAttributeValue(this as never, "error");
  }
  set onerror(listener) {
    setEventAttributeValue(this as never, "error", listener as never);
  }
  get [Symbol.toStringTag]() {
    return "Worker";
  }
}
export const NativeWorker = NativeWorkerClass as unknown as typeof Worker;
export const given: unknown = threads.data ? JSON.parse(threads.data) : undefined;
/** Hermes has no SharedArrayBuffer and no Atomics. */
export const sharesMemory = false;
export { createImageBitmap };
export const onUncaught = onReport;
export const end = endThread;

export function prepare(): void {
  Object.assign(globalThis, { MessageChannel, MessagePort, structuredClone });
  if (!threads.port || Object.hasOwn(globalThis, "postMessage")) return;
  // This is a worker.
  Object.assign(globalThis, {
    // scope.ts calls it. A module can only assign to a name that exists.
    onerror: null,
    postMessage(value: unknown, transfer?: unknown) {
      if (!arguments.length) throw new TypeError("postMessage needs a value");
      send(threads.port, value, transferOf(transfer));
    },
  });
  for (const type of ["message", "messageerror"])
    Object.defineProperty(globalThis, "on" + type, {
      configurable: true,
      enumerable: true,
      get: () => getEventAttributeValue(globalTarget as never, type as never),
      set(listener) {
        setEventAttributeValue(globalTarget as never, type as never, listener);
      },
    });
  deliverTo(globalTarget, threads.port);
}
/** Messages wait until the worker's script has run. */
export function ready(): void {
  threads.start(threads.port);
}
