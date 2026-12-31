// The first import of every worker: what a browser's worker has and Bun's lacks.
// See https://github.com/oven-sh/bun/issues/49114.
import "./embind.ts";
import { EventSource } from "../webgpu/event-source.ts";
import { ProgressEvent } from "../webgpu/progress-event.ts";
import { workerCache } from "./cache.ts";
import { builtins } from "./builtins.ts";
import { offscreen } from "../blitz-dom/offscreen.ts";
import { ImageBitmap, ImageData } from "../blitz-dom/bitmaps.ts";
import { createImageBitmap, end, given, onUncaught } from "./platform.ts";
import { onWeb, sourceOf, webPage } from "./web-address.ts";
import { FAULT, reportFault, resolve, type WorkerFault, type WorkerStart } from "./worker.ts";

export const start = given as WorkerStart;
const location = new URL(onWeb(start.href, start.base));

function faultOf(error: unknown): WorkerFault {
  const stack = String((error as Error | null)?.stack ?? "");
  const [, file, lineno, colno] = /^\s+at (?:.*\()?(.*):(\d+):(\d+)\)?$/m.exec(stack) ?? [];
  return {
    message: "Uncaught " + (error instanceof Error ? `${error.name}: ${error.message}` : error),
    // A compiled script has no address of its own in the stack.
    filename: file && /^(?:https?|blob|data|file):/.test(file) ? file : start.href,
    lineno: Number(lineno ?? 0),
    colno: Number(colno ?? 0),
  };
}
/** A browser reports an uncaught error and goes on. */
export function report(error: unknown): void {
  const fault = faultOf(error);
  // Bun calls onerror with the event, where a browser gives it these arguments.
  const { onerror } = globalThis as { onerror?: OnErrorEventHandler };
  let handled = false;
  Object.assign(globalThis, { onerror: null });
  try {
    if (typeof onerror === "function")
      handled = onerror(fault.message, fault.filename, fault.lineno, fault.colno, error as Error);
  } catch (second) {
    // An error in the handler also reaches the page, but not the handler.
    postMessage({ [FAULT]: faultOf(second) });
  }
  if (!reportFault(fault, error)) handled = true;
  if (onerror) Object.assign(globalThis, { onerror });
  if (handled !== true) postMessage({ [FAULT]: fault });
}
onUncaught(report);

let closing = false;
addEventListener("message", (event) => {
  if (closing) event.stopImmediatePropagation();
});

/** Runs a script that takes a while to load. Its messages wait, as they do for Bun's own workers. */
export async function hold(run: () => unknown): Promise<void> {
  const early: MessageEvent[] = [];
  const keep = (event: MessageEvent) => {
    // The script can also dispatch its own.
    if (!event.isTrusted) return;
    early.push(event);
    event.stopImmediatePropagation();
  };
  addEventListener("message", keep);
  try {
    await run();
  } catch (error) {
    report(error);
  }
  removeEventListener("message", keep);
  for (const { data, ports } of early)
    dispatchEvent(new MessageEvent("message", { data, ports: [...ports] }));
}

const importScripts = (..._: string[]): void => {
  throw new DOMException("A module worker has no importScripts", "NetworkError");
};
/** The scope as a value would keep all of Bun's runtime, so know it by one of its functions. */
class WorkerGlobalScope extends EventTarget {
  static override [Symbol.hasInstance](value: unknown): boolean {
    return (value as { close?: unknown } | null)?.close === close;
  }
}
class DedicatedWorkerGlobalScope extends WorkerGlobalScope {}
/** The task that calls it still ends, and its messages arrive. */
function close(): void {
  closing = true;
  end();
}
const network = fetch;
const address = <T>(input: T): T | string => {
  if (webPage() && (typeof input === "string" || input instanceof URL))
    return sourceOf(input, start.href, start.base);
  return typeof input === "string" ? resolve(input, start.href, start.base).href : input;
};
const apis = {
  name: start.name,
  ...(start.cache && { caches: workerCache(location.href, start.cache) }),
  location,
  ...(webPage() && { origin: location.origin, hyloFiles: start.href }),
  close,
  importScripts,
  reportError: report,
  ProgressEvent,
  EventSource,
  WorkerGlobalScope,
  DedicatedWorkerGlobalScope,
  createImageBitmap,
  ...offscreen,
  ImageBitmap,
  ImageData,
  fetch: (input: string | URL | Request, init?: RequestInit) => network(address(input), init),
  Request: class extends Request {
    constructor(input: string | URL | Request, init?: RequestInit) {
      super(address(input), init);
    }
  },
};
Object.assign(globalThis, apis);
/** What a build puts where a script uses `self` as a value. */
const self = {
  ...builtins,
  ...apis,
  navigator,
  performance,
  crypto,
  queueMicrotask,
  structuredClone: (...args: Parameters<typeof structuredClone>) => globalThis.structuredClone(...args),
  setTimeout,
  setInterval,
  clearTimeout,
  clearInterval,
  addEventListener,
  removeEventListener,
  dispatchEvent,
  // worker.ts can put another one on the scope.
  postMessage: (value: unknown, transfer?: Transferable[]) => globalThis.postMessage(value, transfer as never),
  get onmessage() {
    return globalThis.onmessage;
  },
  set onmessage(handler) {
    globalThis.onmessage = handler;
  },
  get onerror() {
    return globalThis.onerror;
  },
  set onerror(handler) {
    globalThis.onerror = handler;
  },
};
Object.assign(globalThis, { hyloSelf: Object.assign(self, { self }) });
