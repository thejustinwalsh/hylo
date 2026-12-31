// Import this first: it puts the web APIs that Hermes lacks on the global
// object. Hermes itself has queueMicrotask, TextEncoder, TextDecoder, atob and
// btoa. requestAnimationFrame comes from μBrowser's makeRaf.
import { offscreen } from "../../../blitz-dom/offscreen.ts";
import { ImageBitmap, ImageData } from "../../../blitz-dom/bitmaps.ts";
import { native, setExitCode } from "../native.ts";
import { Blob, File } from "./blob.ts";
import { structuredClone } from "./clone.ts";
import { console } from "./console.ts";
import { crypto } from "./crypto.ts";
import * as events from "./events.ts";
import { fetch, Headers, Request, Response } from "./fetch.ts";
import { FormData } from "./form-data.ts";
import { createImageBitmap, Image } from "./images.ts";
import { intl } from "./intl.ts";
import "./language.ts";
import { missing } from "./missing.ts";
import "./network.ts";
import { reportRejection, reportUncaught } from "./report.ts";
import * as streams from "./streams.ts";
import * as timers from "./timers.ts";
import { URL, URLSearchParams } from "./url.ts";
import { copy } from "../copy.ts";
import { makeWasm } from "./wasm.ts";
import { WebSocket } from "./web-socket.ts";
import { userTiming } from "./user-timing.ts";

const started = Date.now();
const { globalTarget } = events;
const own = globalThis as Record<string, unknown>;
const microtask = globalThis.queueMicrotask;
const decodeBase64 = globalThis.atob;
const encodeBase64 = globalThis.btoa;
/** Hermes throws a plain Error for a string that is not base64 or not Latin-1. */
const base64 = (convert: (text: string) => string) =>
  function (text: unknown): string {
    if (arguments.length === 0) throw new TypeError("Not enough arguments");
    try {
      return convert(String(text));
    } catch (error) {
      throw new events.DOMException((error as Error).message, "InvalidCharacterError");
    }
  };

const apis: Record<string, unknown> = {
  hyloCopy: copy,
  console,
  setTimeout: timers.setTimeout,
  setInterval: timers.setInterval,
  clearTimeout: timers.clearTimeout,
  clearInterval: timers.clearInterval,
  queueMicrotask(call: () => void) {
    if (typeof call !== "function") throw new TypeError("queueMicrotask needs a function");
    microtask(() => {
      try {
        call();
      } catch (error) {
        reportUncaught(error);
      }
    });
  },
  performance: Object.assign(new events.EventTarget(), {
    now: native.now,
    timeOrigin: started - native.now(),
    toJSON: () => ({ timeOrigin: started }),
    ...userTiming(native.now),
  }),
  atob: base64(decodeBase64),
  btoa: base64(encodeBase64),
  structuredClone,
  URL,
  URLSearchParams,
  Event: events.Event,
  EventTarget: events.EventTarget,
  CustomEvent: events.CustomEvent,
  ErrorEvent: events.ErrorEvent,
  MessageEvent: events.MessageEvent,
  ProgressEvent: events.ProgressEvent,
  CloseEvent: events.CloseEvent,
  DOMException: events.DOMException,
  AbortController: events.AbortController,
  AbortSignal: events.AbortSignal,
  addEventListener: globalTarget.addEventListener.bind(globalTarget),
  removeEventListener: globalTarget.removeEventListener.bind(globalTarget),
  dispatchEvent: globalTarget.dispatchEvent.bind(globalTarget),
  reportError: reportUncaught,
  Blob,
  File,
  FormData,
  Headers,
  Request,
  Response,
  fetch,
  WebSocket,
  ReadableStream: streams.ReadableStream,
  ReadableStreamDefaultController: streams.ReadableStreamDefaultController,
  ReadableByteStreamController: streams.ReadableByteStreamController,
  ReadableStreamDefaultReader: streams.ReadableStreamDefaultReader,
  WritableStream: streams.WritableStream,
  WritableStreamDefaultController: streams.WritableStreamDefaultController,
  WritableStreamDefaultWriter: streams.WritableStreamDefaultWriter,
  TransformStream: streams.TransformStream,
  TransformStreamDefaultController: streams.TransformStreamDefaultController,
  CountQueuingStrategy: streams.CountQueuingStrategy,
  ByteLengthQueuingStrategy: streams.ByteLengthQueuingStrategy,
  TextDecoderStream: streams.TextDecoderStream,
  TextEncoderStream: streams.TextEncoderStream,
  createImageBitmap,
  crypto,
  Image,
  ...offscreen,
  ImageBitmap,
  ImageData,
  navigator: {
    userAgent: "Hylo Hermes",
    language: native.locale(),
    languages: [native.locale()],
    hardwareConcurrency: native.parallelism(),
    onLine: !native.net.refusal(),
  },
  WebAssembly: makeWasm(),
  self: globalThis,
  Intl: intl,
  ...missing,
};
// The bundler renames a class whose name is also a global one.
for (const [name, value] of Object.entries(apis))
  if (typeof value === "function" && value.name !== name && /^[A-Z]/.test(name))
    Object.defineProperty(value, "name", { value: name, configurable: true });
for (const name of Object.keys(apis))
  Object.defineProperty(own, name, { value: apis[name], configurable: true, writable: true });

interface RejectionTracker {
  enablePromiseRejectionTracker(options: {
    allRejections: boolean;
    onUnhandled(id: number, reason: unknown): void;
    onHandled(id: number): void;
  }): void;
}
(own.HermesInternal as RejectionTracker).enablePromiseRejectionTracker({
  allRejections: true,
  onUnhandled(_, reason) {
    if (reportRejection(reason)) setExitCode(1);
  },
  onHandled() {},
});
