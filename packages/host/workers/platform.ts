// What the engine gives to worker.ts and scope.ts. This one is Bun's. The build for
// Hermes puts hermes/platform.ts in its place, with the same exports.
import { workerData } from "node:worker_threads";
import { bitmapsOf } from "../blitz-dom/bitmaps.ts";
import { decodeImage } from "./decode-image.ts";
import { guardPorts } from "./ports.ts";

/** Starts a thread. It gets `workerData` from the options. */
export const NativeWorker = globalThis.Worker;
/** What the thread that started this one gave to it. */
export const given: unknown = workerData;
/** Whether SharedArrayBuffer and Atomics work between threads. */
export const sharesMemory = true;
/** Called once in each scope, before it makes a worker. */
export const prepare = guardPorts;

/** For a worker. A page has its own, which also takes an element. */
export const createImageBitmap = bitmapsOf(decodeImage);

/** Bun ends a worker at its first uncaught error, unless there is a listener. */
export function onUncaught(report: (error: unknown) => void): void {
  process.on("uncaughtException", report);
  process.on("unhandledRejection", (reason) => console.error("Uncaught (in promise)", reason));
}
/** Ends this thread after the current task. */
export function end(): void {
  setImmediate(() => process.exit(0));
}
