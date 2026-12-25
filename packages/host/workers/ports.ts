// Bun moves a MessagePort that has moved already, as a port that is connected to
// nothing. The standard says DataCloneError, before anything in the list moves.
const moved = new WeakSet<object>();

type Send = (this: unknown, value: unknown, transfer?: unknown) => unknown;
function guard(name: string, native: unknown): never {
  const send = native as Send;
  return function (this: unknown, value: unknown, transfer?: unknown): unknown {
    if (!arguments.length) throw new TypeError(`${name} needs a value`);
    if (transfer === undefined || transfer === null) return send.call(this, value);
    const iterable = Symbol.iterator in Object(transfer);
    const list = iterable ? transfer : (transfer as StructuredSerializeOptions).transfer;
    // An iterator gives its values only once.
    const values = [...((list as Iterable<object> | undefined) ?? [])];
    if (values.some((entry) => moved.has(entry)))
      throw new DOMException("A port in the transfer list has moved already", "DataCloneError");
    const result = send.call(this, value, iterable ? values : { transfer: values });
    for (const entry of values) if (entry instanceof MessagePort) moved.add(entry);
    return result;
  } as never;
}

/** On this scope's structuredClone, its ports, `Worker` and, in a worker, its own postMessage. */
export function guardPorts(): void {
  // The names are spelled out, because the compiler keeps other built-ins read-only.
  MessagePort.prototype.postMessage = guard("postMessage", MessagePort.prototype.postMessage);
  Worker.prototype.postMessage = guard("postMessage", Worker.prototype.postMessage);
  globalThis.structuredClone = guard("structuredClone", globalThis.structuredClone);
  if (typeof globalThis.postMessage === "function")
    globalThis.postMessage = guard("postMessage", globalThis.postMessage);
}
