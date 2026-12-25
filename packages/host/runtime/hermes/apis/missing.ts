// What Hylo does not have on Hermes. Each one exists and fails with a reason, so
// that a program's error names it. `hylo check` will need the same list.
// MessageChannel and ReadableStream are not here: React and three.js test for
// them, and do without.
const reasons = {
  WebSocket: "There is no network on Hermes yet.",
  EventSource: "There is no network on Hermes yet.",
  XMLHttpRequest: "Use fetch, which reads the app's own files.",
  FormData: "Send a string or bytes.",
  Worker: "Hermes runs one thread. Do the work in the page.",
  SharedWorker: "Hermes runs one thread. Do the work in the page.",
};
const message = (name: string, reason: string) => `Hylo has no ${name} on Hermes. ${reason}`;
const fail = (name: string, reason: string) =>
  ({
    [name]: class {
      constructor() {
        throw new Error(message(name, reason));
      }
    },
  })[name]!;

export const missing: Record<string, unknown> = {};
for (const [name, reason] of Object.entries(reasons)) missing[name] = fail(name, reason);

const wasm = "Use a JavaScript or a native decoder.";
const reject = async () => {
  throw new Error(message("WebAssembly", wasm));
};
// For an engine that was built without it.
missing.WebAssembly = {
  ...Object.fromEntries(
    ["Module", "Instance", "Memory", "Table", "Global"].map((name) => [
      name,
      fail("WebAssembly." + name, wasm),
    ]),
  ),
  validate: () => false,
  compile: reject,
  compileStreaming: reject,
  instantiate: reject,
  instantiateStreaming: reject,
};
missing.Intl = Object.fromEntries(
  [
    "Collator",
    "DateTimeFormat",
    "DisplayNames",
    "ListFormat",
    "Locale",
    "NumberFormat",
    "PluralRules",
    "RelativeTimeFormat",
    "Segmenter",
  ].map((name) => [name, fail("Intl." + name, "Format the text in the program.")]),
);

// Hermes' array buffers cannot change their size, and it has no property that says so.
if (!("resizable" in ArrayBuffer.prototype))
  Object.defineProperty(ArrayBuffer.prototype, "resizable", {
    configurable: true,
    get(this: ArrayBuffer) {
      // This fails for a value that is not an ArrayBuffer, as it must.
      return ArrayBuffer.prototype.slice.call(this, 0, 0).byteLength > 0;
    },
  });
