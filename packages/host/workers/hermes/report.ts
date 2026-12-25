// The bundle of a worker has this in the place of apis/report.ts: an uncaught error goes to
// scope.ts, which reports it to the script that made the worker.
let report = (error: unknown): void => console.error("Uncaught", error);
export function onReport(handler: (error: unknown) => void): void {
  report = handler;
}
export const reportUncaught = (error: unknown): void => report(error);
