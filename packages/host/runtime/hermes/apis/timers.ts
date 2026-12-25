// setTimeout, setInterval and the program's loop. native.cpp calls the turn.
import { native, setTurn } from "../native.ts";
import { reportUncaught } from "./report.ts";

interface Timer {
  readonly id: number;
  readonly call: (...args: unknown[]) => unknown;
  readonly args: unknown[];
  /** Milliseconds between calls, or -1 for a timer that runs once. */
  readonly every: number;
  due: number;
  live: boolean;
  /** It waits for the display, because it can start a frame of the page. */
  frame?: boolean;
}
/** By the time they are due, and by the order they were set in. */
const queue: Timer[] = [];
const timers = new Map<number, Timer>();
let nextId = 1;

function insert(timer: Timer): void {
  let low = 0;
  let high = queue.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (queue[middle]!.due <= timer.due) low = middle + 1;
    else high = middle;
  }
  queue.splice(low, 0, timer);
}
function start(call: unknown, delay: unknown, args: unknown[], repeats: boolean): number {
  if (typeof call !== "function")
    throw new TypeError("A timer needs a function. Hermes does not run code from a string.");
  // The delay is a 32-bit integer in a browser too. Bun's shortest is also 1.
  const wait = Math.max(1, (delay as number) | 0);
  const timer: Timer = {
    id: nextId++,
    call: call as Timer["call"],
    args,
    every: repeats ? wait : -1,
    due: native.now() + wait,
    live: true,
  };
  timers.set(timer.id, timer);
  insert(timer);
  return timer.id;
}
export function setTimeout(call: unknown, delay?: unknown, ...args: unknown[]): number {
  return start(call, delay, args, false);
}
export function setInterval(call: unknown, delay?: unknown, ...args: unknown[]): number {
  return start(call, delay, args, true);
}
export function clearTimeout(id?: unknown): void {
  const timer = timers.get(Number(id));
  if (!timer) return;
  timer.live = false;
  timers.delete(timer.id);
  const index = queue.indexOf(timer);
  if (index >= 0) queue.splice(index, 1);
}
export const clearInterval = clearTimeout;
let untilFrame = () => 0;
/** `wait` returns the milliseconds until the display takes the next frame. */
export function paceFrames(wait: () => number): void {
  untilFrame = wait;
}
/** Bun's. It is not in a browser, but the page runtime starts its frames with it. */
export function setImmediate(call: () => void): number {
  const due = native.now() + untilFrame();
  const timer: Timer = { id: nextId++, call, args: [], every: -1, due, live: true, frame: true };
  timers.set(timer.id, timer);
  insert(timer);
  return timer.id;
}

let frame: (() => number) | undefined;
let frameDue = 0;
/**
 * Calls `next` until it returns a negative number. It returns the milliseconds
 * to wait before the next call. Timers run between the calls.
 */
export function drive(next: () => number): void {
  frame = next;
  frameDue = native.now();
}

// One call for each turn, and promises settle after it. A timer that is due
// goes first, but a program that sets a new one in each still gets its frames. A
// turn that ran something returns 0, because the promises can set more timers.
let frameWaited = false;
setTurn(() => {
  const now = native.now();
  const timer = queue[0];
  const timerIsDue = timer !== undefined && timer.due <= now;
  if (frame && frameDue <= now && (!timerIsDue || frameWaited)) {
    frameWaited = false;
    const wait = frame();
    if (wait < 0) frame = undefined;
    else frameDue = native.now() + wait;
    return 0;
  } else if (timerIsDue) {
    frameWaited = true;
    queue.shift();
    const early = timer.frame ? untilFrame() : 0;
    if (early > 0) {
      timer.due = now + early;
      insert(timer);
      return 0;
    }
    // All that wait now belong to this frame. Each would else take a frame of the display for
    // itself, and one that always waits again, like a loading screen, could keep the others out.
    if (timer.frame) {
      const others = queue.filter((other) => other.frame);
      for (const other of others) {
        queue.splice(queue.indexOf(other), 1);
        other.frame = false;
        other.due = now;
        insert(other);
      }
    }
    if (timer.every < 0) timers.delete(timer.id);
    try {
      timer.call.apply(globalThis, timer.args);
    } catch (error) {
      reportUncaught(error);
    }
    if (timer.every >= 0 && timer.live) {
      timer.due = native.now() + timer.every;
      insert(timer);
    }
    return 0;
  }
  const next = Math.min(queue[0]?.due ?? Infinity, frame ? frameDue : Infinity);
  return next === Infinity ? -1 : Math.max(0, next - native.now());
});
