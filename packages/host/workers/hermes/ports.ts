// MessagePort, MessageChannel and structuredClone on Hermes.
import {
  EventTarget,
  DOMException,
  MessageEvent,
} from "../../runtime/hermes/apis/events.ts";
import { getEventAttributeValue, setEventAttributeValue } from "event-target-shim";
import { open, send, transferOf } from "./clone.ts";
import { forget, receiveAt, threads } from "./threads.ts";

const secret = Symbol("MessagePort");
let handleOf: (port: MessagePort) => number;
let setHandle: (port: MessagePort, handle: number) => void;
/** The native port, or 0 for one that has moved or closed. */
export const portAt = (port: MessagePort): number => handleOf(port);
export function moveOut(port: MessagePort): void {
  forget(handleOf(port));
  setHandle(port, 0);
}
/** Gives a target the event for each message that arrives at a native port. */
export function deliverTo(target: EventTarget, handle: number): void {
  receiveAt(handle, (value, handles) => {
    const ports = handles.map((each) => new MessagePort(secret, each));
    const data = open(value, ports);
    Object.freeze(ports);
    const event = new MessageEvent("message", { data, ports }) as unknown as Event;
    // The class takes undefined for a value that was left out, and has null for it.
    if (data === undefined) Object.defineProperty(event, "data", { value: undefined });
    target.dispatchEvent(event);
  });
}

export class MessagePort extends (EventTarget as unknown as typeof globalThis.EventTarget) {
  #handle: number;
  static {
    handleOf = (port) => port.#handle;
    setHandle = (port, handle) => {
      port.#handle = handle;
    };
  }
  constructor(key?: unknown, handle = 0) {
    if (key !== secret) throw new TypeError("Illegal constructor");
    super();
    this.#handle = handle;
    deliverTo(this as unknown as EventTarget, handle);
  }
  postMessage(value: unknown, transfer?: unknown): void {
    if (!arguments.length) throw new TypeError("postMessage needs a value");
    const list = transferOf(transfer);
    if (this.#handle && list.ports.includes(this))
      throw new DOMException("A port cannot be sent to itself", "DataCloneError");
    // A closed port still clones, so that its errors and its transfers are the same.
    send(this.#handle, value, list);
  }
  start(): void {
    if (this.#handle) threads.start(this.#handle);
  }
  close(): void {
    if (!this.#handle) return;
    threads.close(this.#handle);
    moveOut(this);
  }
  get onmessage() {
    return getEventAttributeValue(this as never, "message");
  }
  set onmessage(listener) {
    setEventAttributeValue(this as never, "message", listener as never);
    this.start();
  }
  get onmessageerror() {
    return getEventAttributeValue(this as never, "messageerror");
  }
  set onmessageerror(listener) {
    setEventAttributeValue(this as never, "messageerror", listener as never);
  }
  get [Symbol.toStringTag]() {
    return "MessagePort";
  }
}
export class MessageChannel {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  constructor() {
    const [first, second] = threads.channel();
    this.port1 = new MessagePort(secret, first);
    this.port2 = new MessagePort(secret, second);
  }
  get [Symbol.toStringTag]() {
    return "MessageChannel";
  }
}

/** A message to oneself, so that a clone and a message can never differ. */
export function structuredClone(value: unknown, options?: { transfer?: unknown[] }): unknown {
  if (!arguments.length) throw new TypeError("structuredClone needs a value");
  const list = transferOf(options ?? undefined);
  const [first, second] = threads.channel();
  try {
    send(first, value, list);
    threads.start(second);
    return take(second);
  } finally {
    threads.close(first);
    threads.close(second);
  }
}
function take(handle: number): unknown {
  const [values, handles] = threads.take(handle);
  return open(
    values[0],
    handles.map((each) => new MessagePort(secret, each)),
  );
}
