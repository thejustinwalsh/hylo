// What workers.cpp gives to JavaScript, and the turn of the loop that delivers messages.
interface Threads {
  /** What the script that started this worker gave to it, or "". */
  readonly data: string;
  /** The worker's own end of the channel to that script, or 0. */
  readonly port: number;
  channel(): [number, number];
  send(port: number, value: unknown, buffers: ArrayBuffer[], ports: number[]): void;
  start(port: number): void;
  close(port: number): void;
  take(port: number): [values: unknown[], ports: number[]];
  receive(): [port: number, values: unknown[], ports: number[]] | undefined;
  wait(milliseconds: number): boolean;
  expects(): boolean;
  spawn(module: string, data: string): [worker: number, port: number];
  terminate(worker: number): void;
  /** Hold all workers after their task, or let them go on. */
  pause(paused: boolean): void;
}
const scope = globalThis as unknown as { hyloWorkers: Threads; hyloTurn: () => number };
export const threads = scope.hyloWorkers;

type Deliver = (value: unknown, ports: number[]) => void;
const receivers = new Map<number, Deliver>();
export function receiveAt(port: number, deliver: Deliver): void {
  receivers.set(port, deliver);
}
export function forget(port: number): void {
  receivers.delete(port);
}

let ended = false;
/** Ends this thread after the current task. */
export function endThread(): void {
  ended = true;
}

// The timers of the preset return the time until the next one, and native.cpp sleeps. With
// workers this one sleeps, because a message must be able to wake it. Messages get a few
// milliseconds and then a timer or frame has its turn, so that neither can hold up the other.
// A frame waits for the display, so with one message for each it would be 60 in a second.
const timers = scope.hyloTurn;
const share = 3;
let since = 0;
scope.hyloTurn = () => {
  if (ended) return -1;
  if (!since || performance.now() - since < share) {
    const message = threads.receive();
    if (message) {
      since ||= performance.now();
      const [port, [value], ports] = message;
      receivers.get(port)?.(value, ports);
      return ended ? -1 : 0;
    }
  }
  since = 0;
  const next = timers();
  // A worker looks here whether the app is in the background.
  if (next === 0) return !threads.port || threads.wait(0) ? 0 : -1;
  if (next < 0 && !threads.expects()) return -1;
  // Long, but not for ever: a port can lose its other end without a message.
  return threads.wait(next < 0 ? 1000 : next) ? 0 : -1;
};
