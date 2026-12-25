// Event and EventTarget come from event-target-shim. The rest is on top of it.
import {
  Event as ShimEvent,
  EventTarget as ShimTarget,
  getEventAttributeValue,
  setErrorHandler,
  setEventAttributeValue,
  setWarningHandler,
} from "event-target-shim";
import { setTimeout } from "./timers.ts";
import { reportUncaught } from "./report.ts";

export const Event = ShimEvent;
export const EventTarget = ShimTarget;
setErrorHandler(reportUncaught);
setWarningHandler(() => {});

/** The target of addEventListener on the global object. */
export const globalTarget: EventTarget = new ShimTarget() as unknown as EventTarget;

const codes: Record<string, number> = {
  IndexSizeError: 1,
  HierarchyRequestError: 3,
  WrongDocumentError: 4,
  InvalidCharacterError: 5,
  NoModificationAllowedError: 7,
  NotFoundError: 8,
  NotSupportedError: 9,
  InUseAttributeError: 10,
  InvalidStateError: 11,
  SyntaxError: 12,
  InvalidModificationError: 13,
  NamespaceError: 14,
  InvalidAccessError: 15,
  TypeMismatchError: 17,
  SecurityError: 18,
  NetworkError: 19,
  AbortError: 20,
  URLMismatchError: 21,
  QuotaExceededError: 22,
  TimeoutError: 23,
  InvalidNodeTypeError: 24,
  DataCloneError: 25,
};
export class DOMException extends Error {
  readonly #name: string;
  constructor(message = "", options: string | { name?: string; cause?: unknown } = "Error") {
    super(message);
    this.#name = String(typeof options === "object" ? (options.name ?? "Error") : options);
    if (typeof options === "object" && "cause" in options)
      Object.defineProperty(this, "cause", {
        value: options.cause,
        configurable: true,
        writable: true,
      });
  }
  override get name(): string {
    return this.#name;
  }
  get code(): number {
    return Object.hasOwn(codes, this.#name) ? codes[this.#name]! : 0;
  }
  get [Symbol.toStringTag]() {
    return "DOMException";
  }
}
const constants =
  "INDEX_SIZE DOMSTRING_SIZE HIERARCHY_REQUEST WRONG_DOCUMENT INVALID_CHARACTER NO_DATA_ALLOWED " +
  "NO_MODIFICATION_ALLOWED NOT_FOUND NOT_SUPPORTED INUSE_ATTRIBUTE INVALID_STATE SYNTAX " +
  "INVALID_MODIFICATION NAMESPACE INVALID_ACCESS VALIDATION TYPE_MISMATCH SECURITY NETWORK ABORT " +
  "URL_MISMATCH QUOTA_EXCEEDED TIMEOUT INVALID_NODE_TYPE DATA_CLONE";
for (const [index, name] of constants.split(" ").entries())
  for (const owner of [DOMException, DOMException.prototype])
    Object.defineProperty(owner, name + "_ERR", { value: index + 1, enumerable: true });

type Init = EventInit & Record<string, unknown>;
/** An event class whose fields come from its init, with these defaults. */
function eventClass<const Fields extends Record<string, unknown>>(name: string, defaults: Fields) {
  const made = {
    [name]: class extends ShimEvent<string> {
      constructor(type: string, init?: Init) {
        super(type, init);
        for (const key of Object.keys(defaults)) {
          const value = init?.[key];
          Object.defineProperty(this, key, {
            value: value === undefined ? defaults[key] : value,
            enumerable: true,
          });
        }
      }
      get [Symbol.toStringTag]() {
        return name;
      }
    },
  };
  return made[name]! as unknown as new (type: string, init?: Init) => Event & Fields;
}
export const CustomEvent = eventClass("CustomEvent", { detail: null });
export const ErrorEvent = eventClass("ErrorEvent", {
  message: "",
  filename: "",
  lineno: 0,
  colno: 0,
  error: undefined,
});
export const MessageEvent = eventClass("MessageEvent", {
  data: null,
  origin: "",
  lastEventId: "",
  source: null,
  ports: [],
});
export const CloseEvent = eventClass("CloseEvent", { wasClean: false, code: 0, reason: "" });
export const ProgressEvent = eventClass("ProgressEvent", {
  lengthComputable: false,
  loaded: 0,
  total: 0,
});

const secret = Symbol("AbortSignal");
type State = { aborted: boolean; reason: unknown; steps: Set<() => void>; sources: AbortSignal[] };
const states = new WeakMap<object, State>();
const stateOf = (signal: unknown): State => {
  const state = states.get(signal as object);
  if (!state) throw new TypeError("Illegal invocation: not an AbortSignal");
  return state;
};
function abort(signal: AbortSignal, reason: unknown): void {
  const state = stateOf(signal);
  if (state.aborted) return;
  const why =
    reason === undefined ? new DOMException("The operation was aborted.", "AbortError") : reason;
  // Dependent signals are all aborted before the first event.
  const dependents = [signal];
  state.aborted = true;
  state.reason = why;
  for (const other of dependentsOf.get(signal) ?? []) {
    const next = stateOf(other);
    if (next.aborted) continue;
    next.aborted = true;
    next.reason = why;
    dependents.push(other);
  }
  for (const each of dependents) {
    const { steps } = stateOf(each);
    for (const step of steps) step();
    steps.clear();
    each.dispatchEvent(new ShimEvent("abort") as unknown as Event);
  }
}
const dependentsOf = new WeakMap<AbortSignal, AbortSignal[]>();

export class AbortSignal extends (ShimTarget as unknown as typeof globalThis.EventTarget) {
  constructor(key?: unknown) {
    if (key !== secret) throw new TypeError("Illegal constructor");
    super();
    states.set(this, { aborted: false, reason: undefined, steps: new Set(), sources: [] });
  }
  get aborted(): boolean {
    return stateOf(this).aborted;
  }
  get reason(): unknown {
    return stateOf(this).reason;
  }
  throwIfAborted(): void {
    const { aborted, reason } = stateOf(this);
    if (aborted) throw reason;
  }
  get onabort() {
    return getEventAttributeValue(this as never, "abort");
  }
  set onabort(listener) {
    setEventAttributeValue(this as never, "abort", listener as never);
  }
  static abort(reason?: unknown): AbortSignal {
    const signal = new AbortSignal(secret);
    abort(signal, reason);
    return signal;
  }
  static timeout(milliseconds: number): AbortSignal {
    const wait = Number(milliseconds);
    if (!(wait >= 0 && wait <= Number.MAX_SAFE_INTEGER))
      throw new TypeError("AbortSignal.timeout needs a number of milliseconds");
    const signal = new AbortSignal(secret);
    setTimeout(
      () => abort(signal, new DOMException("The operation timed out.", "TimeoutError")),
      wait,
    );
    return signal;
  }
  static any(signals: Iterable<AbortSignal>): AbortSignal {
    const result = new AbortSignal(secret);
    const state = stateOf(result);
    const list = [...signals];
    list.forEach(stateOf);
    const done = list.find((signal) => signal.aborted);
    if (done) {
      state.aborted = true;
      state.reason = done.reason;
      return result;
    }
    // A dependent signal follows the signals that it was made from.
    for (const signal of list) {
      const { sources } = stateOf(signal);
      for (const source of sources.length ? sources : [signal]) {
        if (state.sources.includes(source)) continue;
        state.sources.push(source);
        const dependents = dependentsOf.get(source);
        if (dependents) dependents.push(result);
        else dependentsOf.set(source, [result]);
      }
    }
    return result;
  }
  get [Symbol.toStringTag]() {
    return "AbortSignal";
  }
}
/** Runs `step` when the signal aborts, before its event. */
export function onAbort(signal: AbortSignal, step: () => void): () => void {
  const { steps } = stateOf(signal);
  steps.add(step);
  return () => steps.delete(step);
}
export class AbortController {
  readonly #signal = new AbortSignal(secret);
  get signal(): AbortSignal {
    return this.#signal;
  }
  abort(reason?: unknown): void {
    abort(this.#signal, reason);
  }
  get [Symbol.toStringTag]() {
    return "AbortController";
  }
}
