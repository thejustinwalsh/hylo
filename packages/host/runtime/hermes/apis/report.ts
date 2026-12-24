// An error that no code caught: an "error" event, and the console if no
// listener called preventDefault, as in a browser.
import { ErrorEvent, globalTarget } from "./events.ts";

export function reportUncaught(error: unknown): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const event = new ErrorEvent("error", { error, message, cancelable: true });
  if (globalTarget.dispatchEvent(event)) console.error("Uncaught", error);
}
