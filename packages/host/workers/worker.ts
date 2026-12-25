// The page's `Worker` over Bun's own, which is a thread with its own heap. Bun's
// differs from a browser's in what it finds, and in what it does after an error.
// scope.ts is the other side. A build and the dev host say where the code is.
import { guardPorts } from "./ports.ts";

/** What a worker is told as it starts. scope.ts reads it. */
export interface WorkerStart {
  readonly href: string;
  readonly name: string;
  readonly type: string;
  /** The page's address, for the files of the app. */
  readonly base: string;
}
/** An uncaught error of a worker on its way to the thread that made it. */
export interface WorkerFault {
  readonly message: string;
  readonly filename: string;
  readonly lineno: number;
  readonly colno: number;
}
/** Marks a message that carries an error. */
export const FAULT = "hylo:worker-error";

export interface WorkerFiles {
  /** The address of the page or of the worker that this scope belongs to. */
  readonly href: string;
  readonly base: string;
  /** The module that Bun starts for the script at `href`, or undefined if the app has none. */
  module(href: string): string | undefined;
}

/** Resolve an address. A path from the root starts at the app's folder, as on a site of its own. */
export function resolve(text: string, href: string, base: string): URL {
  return /^\/(?!\/)/.test(text) && base.startsWith("file:")
    ? new URL("." + text, base)
    : new URL(text, href);
}

/** Fires `error` at the scope, as for an uncaught error. False if a handler cancelled it. */
export function reportFault(fault: WorkerFault, error: unknown = null): boolean {
  return dispatchEvent(new ErrorEvent("error", { ...fault, error, cancelable: true }));
}

/** Puts `Worker` on this scope, so that a worker can start others too. */
export function installWorkers(files: WorkerFiles): void {
  const Native = globalThis.Worker;
  guardPorts();
  class Worker extends Native {
    constructor(script: string | URL, options: WorkerOptions = {}) {
      if (!arguments.length) throw new TypeError("Worker needs the address of a script");
      const type = options?.type ?? "classic";
      if (type !== "classic" && type !== "module")
        throw new TypeError(`A worker cannot have the type "${type}"`);
      let href: string;
      try {
        ({ href } = resolve(String(script), files.href, files.base));
      } catch {
        throw new DOMException(`"${script}" is not an address`, "SyntaxError");
      }
      const start: WorkerStart = {
        href,
        name: String(options?.name ?? ""),
        type,
        base: files.base,
      };
      // Without a module, Bun fires `error` with the address.
      super(files.module(href) ?? href, { workerData: start } as WorkerOptions);
      super.addEventListener("message", (event) => {
        const fault = (event.data as Record<string, WorkerFault> | null)?.[FAULT];
        if (!fault) return;
        event.stopImmediatePropagation();
        this.dispatchEvent(new ErrorEvent("error", { ...fault, cancelable: true }));
      });
      super.addEventListener("error", (event) => {
        // After the game's own handlers.
        setTimeout(() => {
          const { message, filename, lineno, colno } = event;
          if (!event.defaultPrevented) reportFault({ message, filename, lineno, colno });
        });
      });
    }
  }
  // Shared memory works here, and libraries ask this before they use it.
  Object.assign(globalThis, { Worker, crossOriginIsolated: true });
}
