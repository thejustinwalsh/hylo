// An error that no code caught: an "error" or "unhandledrejection" event, and the console if no
// listener called preventDefault, as in a browser.
import { ErrorEvent, Event, globalTarget } from "./events.ts";

/** Whether the program let the event pass. A page has a window, with listeners of its own. */
function passes(event: globalThis.Event): boolean {
  const scope = globalThis as { dispatchEvent?: (event: globalThis.Event) => unknown };
  try {
    if (scope.dispatchEvent) scope.dispatchEvent(event);
    else globalTarget.dispatchEvent(event);
  } catch (error) {
    // Not another event, which the same listener would get.
    console.error("Uncaught", error);
  }
  return !event.defaultPrevented;
}

let taker: ((error: unknown) => void) | undefined;
/** In a worker, scope.ts takes uncaught errors and reports them to the script that made it. */
export function onReport(take: (error: unknown) => void): void {
  taker = take;
}
export function reportUncaught(error: unknown): void {
  if (taker) return taker(error);
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const passed = passes(new ErrorEvent("error", { error, message, cancelable: true }) as never);
  // A page prints it itself. See `report` in blitz-dom/page.ts.
  if (passed && !("document" in globalThis)) console.error("Uncaught", error);
}
/** The same for a promise that nothing handles. True if the program did not take it. */
export function reportRejection(reason: unknown): boolean {
  const event = new Event("unhandledrejection", { cancelable: true });
  const passed = passes(Object.assign(event, { reason }) as never);
  if (passed) console.error("Uncaught (in promise)", reason);
  return passed;
}
